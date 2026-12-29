// Фоновая память: короткое резюме каждого чата и общий портрет пользователя.
// Модель выполняет ТОЛЬКО телефон (lib/relay.js): воркер изолята собирает
// сжатый вход и шлёт задание; ответ телефон возвращает колбэком
// (phoneIngest пишет conversations.summary / users.portrait).
// Хранение экономное: по одному текстовому полю на чат и на пользователя.
import { db, cache, tasks } from "sdk";
import { and, eq, desc, isNull, sql } from "sdk/db";
import { messages, users, conversations } from "../schema.js";
import { getChatModel } from "./nvidia.js";
import { sendTaskAsync, relayUnavailable } from "./relay.js";

// Сжатие входа: каждое сообщение урезается, весь диалог ограничен бюджетом.
export const MAX_CHARS_PER_MESSAGE = 800;
export const MAX_DIALOG_CHARS = 24000;
export const MAX_MESSAGES_SCAN = 120;
// Сколько чатов ставим в очередь за один запуск (manage/run лимитирован).
export const CHATS_PER_RUN = 3;
export const USERS_PER_RUN = 20;
// Лок «уже в работе» в платформенном кэше: переживает потерянный колбэк,
// по истечении TTL чат/пользователь снова доступен для обработки.
export const DIGEST_LOCK_TTL = 1800;

// Промпт резюме чата: резюме остаётся единственной памятью о переписке
// и единственным входом для портрета пользователя.
export const SUMMARY_PROMPT = [
  "Ты — модуль памяти. Сожми переписку пользователя с ассистентом SAWAP в короткое резюме.",
  "",
  "Задача: резюме будет единственным, что останется от этого чата, и по резюме всех чатов потом собирают портрет пользователя. Сохрани всё, что говорит о человеке и о смысле разговора, и ничего лишнего.",
  "",
  "Что фиксировать (только если это есть в переписке):",
  "- Тема: о чём разговор, одним предложением.",
  "- Задачи: что пользователь просил сделать или хочет получить.",
  "- Вопросы: что он спрашивал, что осталось непонятным.",
  "- Предпочтения: требования к ответам, стилю, формату, инструментам, языку.",
  "- Факты: устойчивые сведения о пользователе (профессия, город, проекты, стек, привычки), договорённости и решения.",
  "- Открытое: незакрытые вопросы и обещанные следующие шаги.",
  "",
  "Правила:",
  "- Только то, что реально есть в переписке. Не додумывай, не оценивай, не пересказывай каждый ответ ассистента.",
  "- Пиши по-русски, сжато, телеграфным стилем, без вступлений и выводов.",
  "- Формат: строки «Метка: текст». Метки из списка выше, пустые строки пропускай.",
  "- Весь ответ не длиннее 700 символов. Если переписка пустая или служебная, ответь ровно: «Служебный диалог без содержания».",
].join("\n");

// Промпт портрета: обобщение по резюме всех чатов пользователя.
export const PORTRAIT_PROMPT = [
  "Ты — модуль памяти. По резюме всех чатов пользователя собери его общий портрет.",
  "",
  "Портрет будет единственным описанием пользователя, поэтому в нём должны остаться его привычки, предпочтения, манера общения, повторяющиеся темы и задачи, отдельные заметки и важные факты.",
  "",
  "Структура (только непустые разделы):",
  "- Привычки: что делает регулярно (как спрашивает, как часто, что повторяет).",
  "- Предпочтения: к ответам, стилю, формату, языку, инструментам, моделям.",
  "- Манера общения: тон, краткость, язык, вежливость, особенности формулировок.",
  "- Темы и задачи: о чём пишет и что делает чаще всего.",
  "- Заметки: отдельные факты, решения, договорённости, открытые вопросы.",
  "",
  "Правила:",
  "- Только то, что следует из резюме. Не додумывай и не приписывай человеку того, чего нет.",
  "- Пиши по-русски, сжато, без вступлений.",
  "- Формат: «Метка: текст», каждый раздел одной-двумя строками.",
  "- Весь ответ не длиннее 1500 символов.",
].join("\n");

// Чаты-должники: резюме ещё нет, есть сообщения, нет активного хода.
// Порядок по id + курсор, чтобы длинная очередь шла порциями.
export async function pickConversationsToSummarize(cursor = 0, limit = CHATS_PER_RUN) {
  return db.all(sql`
    SELECT c.id AS id, c.tg_id AS tgId, c.title AS title, c.history_version AS historyVersion
    FROM conversations c
    WHERE c.summary IS NULL AND c.deleting_at IS NULL
      AND c.id > ${cursor}
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.tg_id = c.tg_id)
      AND NOT EXISTS (
        SELECT 1 FROM turns t
        WHERE t.conversation_id = c.id AND t.tg_id = c.tg_id AND t.status NOT IN ('done', 'error', 'stopped')
      )
    ORDER BY c.id ASC
    LIMIT ${limit}
  `);
}

// Выжимка диалога: последние сообщения в пределах бюджета символов.
// Ранние сообщения опускаются первыми — свежий конец информативнее.
export async function loadDialogExcerpt(convId, tgId) {
  if (tgId == null) throw new Error("Не указан владелец диалога");
  const rows = await db
    .select({ id: messages.id, role: messages.role, content: messages.content })
    .from(messages)
    .where(
      and(eq(messages.conversationId, convId), eq(messages.tgId, tgId)),
    )
    .orderBy(desc(messages.id))
    .limit(MAX_MESSAGES_SCAN)
    .all();
  const list = rows.filter(
    (m) => m.role === "user" || m.role === "assistant",
  );
  let total = 0;
  const kept = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    const who = m.role === "user" ? "Пользователь" : "SAWAP";
    const line = `${who}: ${String(m.content ?? "").slice(0, MAX_CHARS_PER_MESSAGE)}`;
    if (kept.length && total + line.length > MAX_DIALOG_CHARS) break;
    kept.push(line);
    total += line.length + 1;
  }
  kept.reverse();
  return {
    lines: kept,
    truncated: kept.length < list.length,
    lastId: list.length ? list[list.length - 1].id : null,
  };
}

// Задание на телефон для резюме одного чата.
export async function dispatchSummary(conv) {
  const excerpt = await loadDialogExcerpt(conv.id, conv.tgId);
  if (!excerpt.lines.length) return { skipped: "empty" };
  const model = await getChatModel();
  const body = [
    conv.title ? `Чат: ${String(conv.title).slice(0, 120)}` : null,
    excerpt.truncated ? "(ранние сообщения опущены — диалог длинный)" : null,
    excerpt.lines.join("\n"),
  ]
    .filter(Boolean)
    .join("\n");
  const attemptNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  const reserved = await db.update(conversations).set({ summaryAttempt: attemptNonce }).where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId), eq(conversations.historyVersion, Number(conv.historyVersion) || 0), isNull(conversations.deletingAt))).run();
  if (Number(reserved?.rowsAffected) !== 1) return { skipped: "stale" };
  await sendTaskAsync({
    type: "llm",
    turnId: null,
    kind: "summary",
    attemptNonce,
    ingest: "none",
    convId: conv.id,
    tgId: conv.tgId,
    historyVersion: Number(conv.historyVersion) || 0,
    model,
    messages: [
      { role: "system", content: SUMMARY_PROMPT },
      { role: "user", content: body },
    ],
    opts: { temperature: 0.2, maxTokens: 700, reasoningEffort: "low" },
  });
  return { sent: true, chars: body.length };
}

async function tryLock(key) {
  try {
    return await cache.add(key, 1, { ttl: DIGEST_LOCK_TTL });
  } catch (_) {
    return true; // кэш недоступен — не блокируем работу, риск дубля мал
  }
}

async function unlock(key) {
  try {
    await cache.delete(key);
  } catch (_) {}
}

// Воркер резюме: порция чатов без резюме, затем сам себя досылает в очередь.
export async function runDigestChats(input = {}) {
  const dryRun = Boolean(input.dryRun);
  const attempts = Number(input.attempts) || 0;
  let cursor = Math.max(0, Number(input.cursor) || 0);
  const limit = Math.min(Math.max(Number(input.limit) || CHATS_PER_RUN, 1), 5);
  if (!dryRun && (await relayUnavailable())) {
    if (attempts < 3)
      await tasks
        .enqueue(
          "digestChats",
          { ...input, attempts: attempts + 1 },
          { delay: 1800 },
        )
        .catch(() => {});
    return { ok: false, reason: "relay_unavailable", retry: attempts < 3 };
  }
  const picked = await pickConversationsToSummarize(cursor, limit);
  const processed = [];
  for (const conv of picked) {
    cursor = conv.id;
    if (dryRun) {
      processed.push({ id: conv.id, tgId: conv.tgId, title: conv.title });
      continue;
    }
    const key = `digest:sum:${conv.id}`;
    if (!(await tryLock(key))) {
      processed.push({ id: conv.id, skipped: "locked" });
      continue;
    }
    try {
      const r = await dispatchSummary(conv);
      if (r.skipped) await unlock(key);
      processed.push({ id: conv.id, ...r });
    } catch (e) {
      await unlock(key);
      return {
        ok: false,
        reason: String(e?.message ?? e).slice(0, 200),
        cursor,
        processed,
      };
    }
  }
  const more =
    picked.length === limit ? await pickConversationsToSummarize(cursor, 1) : [];
  if (!dryRun && more.length)
    await tasks
      .enqueue("digestChats", { ...input, attempts: 0, cursor }, { delay: 120 })
      .catch(() => {});
  return { ok: true, cursor, processed, more: more.length > 0 };
}

// Воркер портрета: один пользователь = одно задание по резюме его чатов.
export async function runDigestProfile(input = {}) {
  const dryRun = Boolean(input.dryRun);
  const attempts = Number(input.attempts) || 0;
  const onlyTgId = Number(input.tgId) || 0;
  if (!dryRun && (await relayUnavailable())) {
    if (attempts < 3)
      await tasks
        .enqueue(
          "digestProfile",
          { ...input, attempts: attempts + 1 },
          { delay: 1800 },
        )
        .catch(() => {});
    return { ok: false, reason: "relay_unavailable", retry: attempts < 3 };
  }
  const rows = await db.all(sql`
    SELECT c.tg_id AS tgId, count(*) AS n
    FROM conversations c
    WHERE c.summary IS NOT NULL AND c.deleting_at IS NULL
      ${onlyTgId ? sql`AND c.tg_id = ${onlyTgId}` : sql``}
    GROUP BY c.tg_id
    ORDER BY c.tg_id ASC
    LIMIT ${USERS_PER_RUN}
  `);
  const processed = [];
  for (const row of rows) {
    const tgId = Number(row.tgId);
    if (!tgId) continue;
    if (dryRun) {
      processed.push({ tgId, chats: Number(row.n) });
      continue;
    }
    const key = `digest:prt:${tgId}`;
    if (!(await tryLock(key))) {
      processed.push({ tgId, skipped: "locked" });
      continue;
    }
    try {
      const owner = await db.select().from(users).where(eq(users.tgId, tgId)).get();
      if (!owner) { await unlock(key); continue; }
      const snapshotRows = await db.all(sql`SELECT COALESCE(json_group_array(json_array(id, history_version, title, summary, updated_at, deleting_at)), '[]') AS snapshot FROM (SELECT id, history_version, title, summary, updated_at, deleting_at FROM conversations WHERE tg_id = ${tgId} ORDER BY id)`);
      const portraitSnapshot = String(snapshotRows[0]?.snapshot ?? '[]');
      const sums = await db.all(sql`
        SELECT c.title AS title, c.summary AS summary
        FROM conversations c
        WHERE c.tg_id = ${tgId} AND c.summary IS NOT NULL AND c.deleting_at IS NULL
        ORDER BY c.updated_at DESC, c.id DESC
        LIMIT 40
      `);
      if (!sums.length) {
        await unlock(key);
        processed.push({ tgId, skipped: "no_summaries" });
        continue;
      }
      const body = sums
        .map(
          (s, i) =>
            `# Чат ${i + 1}${s.title ? `: ${String(s.title).slice(0, 100)}` : ""}\n${String(s.summary).slice(0, 1500)}`,
        )
        .join("\n\n")
        .slice(0, 40000);
      const model = await getChatModel();
      await sendTaskAsync({
        type: "llm",
        turnId: null,
        kind: "portrait",
        ingest: "none",
        tgId,
        portraitVersion: Number(owner.portraitVersion) || 0,
        portraitSnapshot,
        model,
        messages: [
          { role: "system", content: PORTRAIT_PROMPT },
          {
            role: "user",
            content: `Резюме чатов пользователя (от новых к старым):\n\n${body}`,
          },
        ],
        opts: { temperature: 0.3, maxTokens: 1200, reasoningEffort: "low" },
      });
      processed.push({ tgId, chats: sums.length, sent: true });
    } catch (e) {
      await unlock(key);
      return {
        ok: false,
        reason: String(e?.message ?? e).slice(0, 200),
        processed,
      };
    }
  }
  const more = rows.length === USERS_PER_RUN;
  if (!dryRun && more)
    await tasks
      .enqueue("digestProfile", { ...input, attempts: 0 }, { delay: 120 })
      .catch(() => {});
  return { ok: true, processed, more };
}
