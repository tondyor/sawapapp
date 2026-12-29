// Память диалога: пользователи (данные из initData), чаты, сообщения.
// Все чтения сообщений фильтруются по tg_id из initData — доступ к чужим
// перепискам запрещён на уровне запросов. Сжатие длинной истории (чекпоинт)
// выполняется телефоном в фоне, ход оно не блокирует.
import { db, cache } from "sdk";
import { eq, and, desc, gt, inArray, isNull } from "sdk/db";
import { users, conversations, messages, messageFiles, turns } from "../schema.js";
import {
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_CHARS,
  SYSTEM_PROMPT,
} from "./config.js";
import { getChatModel } from "./nvidia.js";
import { sendTaskAsync } from "./relay.js";
import { shouldInvalidateCompaction } from "./compaction.js";

// Сжатие истории инкрементальное: курсор conversations.checkpoint_upto —
// id последнего сообщения, покрытого чекпоинтом. Порог считается по НЕсжатой
// части истории. Сводка пишется только двумя путями: автосжатие харнеса на
// пороге (compactIfNeeded при подготовке хода) и прямая команда пользователя
// (эндпоинт compactConversation → requestCheckpoint). Никакой предзаписи
// сводки в фоне не существует.
const COMPACT_TOKEN_LIMIT = 600_000;
const CHARS_PER_TOKEN = 4;
// Порция сообщений в одном задании сжатия: курсор уходит до последнего
// включённого сообщения, остальное доожмут следующие проходы.
const COMPACT_MAX_MESSAGES = 800;
// Лок «сжатие уже выполняется» в платформенном кэше (10 минут).
const COMPACT_LOCK_TTL = 600;
// Ручное сжатие, по которому курсор так и не дошёл до цели: задание
// потерялось — клиент показывает честное «не удалось».
const COMPACT_STALE_MS = 15 * 60 * 1000;

export function estimateHistoryTokens(rows) {
  let chars = 0;
  for (const m of rows ?? []) chars += String(m?.content ?? "").length;
  return Math.round(chars / CHARS_PER_TOKEN);
}

const CHECKPOINT_PROMPT = [
  "Ты — модуль памяти чата. Обнови чекпоинт диалога с учётом новых сообщений.",
  "",
  "Правила:",
  "- Новые сообщения важнее текущего чекпоинта: противоречащее, дополняющее и исполненное приводит чекпоинт к актуальному состоянию.",
  "- Сохраняй всё значимое для продолжения диалога: факты, имена, числа, решения, договорённости, предпочтения, незакрытые вопросы и обещанные шаги.",
  "- Устаревшее убирай, повторяющееся объединяй. Ничего не додумывай.",
  "- Пиши по-русски, сжато, без вступлений и пояснений.",
  "Формат ответа — строго:",
  "<conversation-checkpoint>",
  "...обновлённое резюме диалога...",
  "</conversation-checkpoint>",
].join("\n");

// Несжатые сообщения диалога: всё после курсора checkpoint_upto.
async function uncompactedRows(conv, cols = { content: messages.content }) {
  return db
    .select(cols)
    .from(messages)
    .where(
      conv.checkpointUpto
        ? and(
            eq(messages.conversationId, conv.id),
            eq(messages.tgId, conv.tgId),
            gt(messages.id, conv.checkpointUpto),
          )
        : and(
            eq(messages.conversationId, conv.id),
            eq(messages.tgId, conv.tgId),
          ),
    )
    .all();
}

// Сжатие выполняет телефон (модель не вызывается из изолята): задание уходит
// вебхуком, результат телефон вернёт колбэком — чекпоинт и курсор сохранятся
// к следующему ходу. Ручной вызов (плагин «Сжать диалог») идёт без порога
// и записывает событие compaction: клиент по нему показывает блок
// «Сжатие сессии» (before — размер сессии по формуле панели на момент нажатия).
export async function requestCheckpoint(conv, { manual = false, before = 0 } = {}) {
  // Вход сжатия — разрешённое состояние: сводка, описывающая уже удалённые
  // сообщения (был откат), не база для «новое важнее старого», а мусор.
  const ck = await resolveCheckpoint(conv);
  const base = { ...conv, checkpoint: ck.checkpoint, checkpointUpto: ck.checkpointUpto };
  const rows = await uncompactedRows(base, {
    id: messages.id,
    role: messages.role,
    content: messages.content,
  });
  const usable = rows
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(0, COMPACT_MAX_MESSAGES);
  if (!usable.length) return { skipped: "empty", estimate: 0 };
  const key = `ckpt:${conv.id}`;
  let locked = true;
  try {
    locked = await cache.add(key, 1, { ttl: COMPACT_LOCK_TTL });
  } catch (_) {
    locked = true; // кэш недоступен — не блокируем, риск дубля мал
  }
  if (!locked) return { skipped: "running", estimate: 0 };
  const upto = usable[usable.length - 1].id;
  if (manual) {
    await db
      .update(conversations)
      .set({ compaction: { before, upto, at: Date.now(), manual: true } })
      .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId)));
  }
  let attemptNonce = null;
  try {
    const bytes = new Uint8Array(24);
    globalThis.crypto.getRandomValues(bytes);
    attemptNonce = Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
    const claim = await db.update(conversations).set({ checkpointAttempt:attemptNonce }).where(and(
      eq(conversations.id,conv.id), eq(conversations.tgId,conv.tgId),
      eq(conversations.historyVersion,Number(conv.historyVersion) || 0), isNull(conversations.deletingAt))).run();
    if (Number(claim?.rowsAffected) !== 1) {
      try { await cache.delete(key); } catch (_) {}
      return { skipped:"stale", estimate:0 };
    }
    const model = await getChatModel();
    const body = [
      base.checkpoint ? `[Текущий чекпоинт]\n${base.checkpoint}` : null,
      usable
        .map(
          (m) =>
            `${m.role === "user" ? "Пользователь" : "SAWAP"}: ${String(m.content ?? "").slice(0, 1500)}`,
        )
        .join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
    await sendTaskAsync({
      type: "llm",
      turnId: null,
      kind: "checkpoint",
      ingest: "none",
      convId: conv.id,
      tgId: conv.tgId,
      historyVersion: Number(conv.historyVersion) || 0,
      attemptNonce,
      // Курсор уходит телефону: колбэк запишет его вместе с чекпоинтом.
      upto,
      model,
      messages: [
        { role: "system", content: CHECKPOINT_PROMPT },
        { role: "user", content: body },
      ],
      opts: { temperature: 0.2, maxTokens: 3e3, reasoningEffort: "low" },
    });
    const estimate = estimateHistoryTokens(usable);
    return {
      queued: true,
      estimate,
      upto,
      note: `compact: Сжимаю историю диалога (~${Math.max(1, Math.round(estimate / 1000))}k токенов)`,
    };
  } catch (e) {
    if (attemptNonce) {
      try { await db.update(conversations).set({ checkpointAttempt:null }).where(and(
        eq(conversations.id,conv.id),eq(conversations.tgId,conv.tgId),
        eq(conversations.checkpointAttempt,attemptNonce))).run(); } catch (_) {}
    }
    try {
      await cache.delete(key);
    } catch (_) {}
    // Событие без результата не оставляем: блок в интерфейсе не появится.
    if (manual) {
      try {
        await db
          .update(conversations)
          .set({ compaction: null })
          .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId)));
      } catch (_) {}
    }
    throw e;
  }
}

// Размер сессии для панели контекста: реальный prompt последнего ответа
// модели, иначе оценка (последние 100 сообщений + системный промпт).
// Та же формула, что в getHistory, — числа панели и блока совпадают.
export async function estimateSessionTokens(convId, tgId) {
  const rows = await getHistory(convId, tgId, 100);
  for (let i = rows.length - 1; i >= 0; i--) {
    const p = rows[i]?.meta?.tokens?.prompt;
    if (typeof p === "number" && p > 0) return p;
  }
  return (
    estimateHistoryTokens(rows) + Math.round(String(SYSTEM_PROMPT).length / 4)
  );
}

// Состояние ручной компактизации для клиента. done/failed вычисляются при
// чтении: телефон не пишет ничего, кроме чекпоинта и курсора (как раньше).
// after — оценка нового контекста модели: системный промпт + чекпоинт +
// последние MAX_HISTORY_MESSAGES сообщений после курсора.
export async function describeCompaction(conv) {
  const meta = conv?.compaction;
  if (!meta || !Number(meta.upto)) return null;
  // Сводка, описывающая уже удалённые сообщения (был откат), события
  // сжатия не представляет — блока «Сжатие сессии» нет.
  const ck = await resolveCheckpoint(conv);
  if (ck.stale) return null;
  const upto = Number(meta.upto);
  const before = Number(meta.before) || 0;
  const at = Number(meta.at) || 0;
  const done = (Number(ck.checkpointUpto) || 0) >= upto;
  if (!done) {
    const failed = Date.now() - at > COMPACT_STALE_MS;
    return { status: failed ? "failed" : "pending", before, upto, at, after: null, text: null };
  }
  const tail = await db
    .select({ content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conv.id),
        eq(messages.tgId, conv.tgId),
        gt(messages.id, upto),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(MAX_HISTORY_MESSAGES)
    .all();
  const after =
    Math.round(String(ck.checkpoint ?? "").length / 4) +
    estimateHistoryTokens(tail) +
    Math.round(String(SYSTEM_PROMPT).length / 4);
  return {
    status: "done",
    before,
    upto,
    at,
    after,
    text: String(ck.checkpoint ?? ""),
  };
}

// Сжатая версия диалога валидна, только если сообщение-якорь
// (checkpoint_upto) ещё существует: после отката к более раннему сообщению
// якорь удаляется, и сводка перестаёт соответствовать истории. Проверка
// закрывает и гонку с телефоном: результат уже запущенного сжатия может
// прийти после отката, а запись телефона безусловна (phone/agent.mjs) —
// сводку с удалённым якорем гасим при первом же чтении.
export async function resolveCheckpoint(conv) {
  if (!conv?.checkpoint)
    return { checkpoint: null, checkpointUpto: null, stale: false };
  const upto = Number(conv.checkpointUpto) || 0;
  const anchor = upto
    ? await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            eq(messages.tgId, conv.tgId),
            eq(messages.id, upto),
          ),
        )
        .get()
    : null;
  if (anchor)
    return { checkpoint: conv.checkpoint, checkpointUpto: upto, stale: false };
  // Якоря нет: сводка описывает удалённые сообщения — сбрасываем её вместе
  // с курсором и событием ручного сжатия.
  await db
    .update(conversations)
    .set({ checkpoint: null, checkpointUpto: null, compaction: null })
    .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId)));
  return { checkpoint: null, checkpointUpto: null, stale: true };
}

// Автосжатие харнеса: только когда несжатая часть истории достигла порога.
export async function compactIfNeeded(conv) {
  const base = {
    checkpoint: null,
    compacted: false,
    estimate: 0,
  };
  if (!conv?.id) return base;
  // Порог считается по разрешённому курсору: висячий курсор (после отката)
  // иначе навсегда исключил бы оставшуюся историю из пережатия.
  const ck = await resolveCheckpoint(conv);
  base.checkpoint = ck.checkpoint;
  const rows = await uncompactedRows({
    ...conv,
    checkpointUpto: ck.checkpointUpto,
  });
  const estimate = estimateHistoryTokens(rows);
  base.estimate = estimate;
  if (estimate <= COMPACT_TOKEN_LIMIT) return base;
  try {
    const r = await requestCheckpoint({
      ...conv,
      checkpoint: ck.checkpoint,
      checkpointUpto: ck.checkpointUpto,
    });
    if (r.queued) return { ...base, compacted: "queued", note: r.note };
  } catch (_) {
    // Телефон недоступен — сжатие повторится на следующем ходе, ход не мешаем.
  }
  return base;
}

// Пользователь: строка создаётся/обновляется при открытии Mini App —
// данные берутся из проверенного Telegram initData.
export async function ensureUser(tgUser) {
  if (!tgUser || !tgUser.id) throw new Error("Нет пользователя Telegram");
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.tgId, tgUser.id))
    .get();
  const now = new Date();
  if (existing) {
    const patch = { lastSeenAt: now };
    if (tgUser.first_name && tgUser.first_name !== existing.name)
      patch.name = tgUser.first_name;
    if ((tgUser.last_name ?? null) !== (existing.lastName ?? null))
      patch.lastName = tgUser.last_name ?? null;
    if ((tgUser.username ?? null) !== (existing.username ?? null))
      patch.username = tgUser.username ?? null;
    if ((tgUser.language_code ?? null) !== (existing.languageCode ?? null))
      patch.languageCode = tgUser.language_code ?? null;
    if ((tgUser.photo_url ?? null) !== (existing.photoUrl ?? null))
      patch.photoUrl = tgUser.photo_url ?? null;
    if ((tgUser.is_premium ?? false) !== Boolean(existing.isPremium))
      patch.isPremium = Boolean(tgUser.is_premium);
    await db.update(users).set(patch).where(and(eq(users.id, existing.id), eq(users.tgId, tgUser.id)));
    return { ...existing, ...patch };
  }
  const [row] = await db
    .insert(users)
    .values({
      tgId: tgUser.id,
      name: tgUser.first_name ?? null,
      lastName: tgUser.last_name ?? null,
      username: tgUser.username ?? null,
      languageCode: tgUser.language_code ?? null,
      photoUrl: tgUser.photo_url ?? null,
      isPremium: Boolean(tgUser.is_premium),
      lastSeenAt: now,
    })
    .returning();
  return row;
}

export async function latestConversation(userRow) {
  return db
    .select()
    .from(conversations)
    .where(and(eq(conversations.tgId, userRow.tgId), isNull(conversations.deletingAt)))
    .orderBy(desc(conversations.updatedAt))
    .limit(1)
    .get();
}

export async function createConversation(userRow, title = null) {
  const [conv] = await db
    .insert(conversations)
    .values({ userId: userRow.id, tgId: userRow.tgId, title })
    .returning();
  return conv;
}

export async function ensureConversation(userRow) {
  const existing = await latestConversation(userRow);
  return existing ?? createConversation(userRow);
}

// Владелец чата проверяется здесь: чужой chatId возвращает null.
export async function getConversationById(convId, tgId) {
  const conv = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, convId), eq(conversations.tgId, tgId), isNull(conversations.deletingAt)))
    .get();
  if (!conv) return null;
  return conv;
}

export async function appendMessage(conv, role, content, meta = null, jobId = null) {
  const [m] = await db
    .insert(messages)
    .values({
      tgId: conv.tgId,
      conversationId: conv.id,
      role,
      content,
      ...(jobId ? { jobId } : {}),
      ...(meta ? { meta } : {}),
    })
    .returning();
  const patch = { updatedAt: new Date() };
  if (role === "user" && (!conv.title || conv.title === "Новый диалог"))
    patch.title = content.slice(0, 80);
  await db
    .update(conversations)
    .set(patch)
    .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId)));
  return m;
}

// Вложения живут в message_files (там их проверяет CHECK БД); для остального
// кода и клиента они выглядят как meta.attachments, как и раньше.
async function attachMessageFiles(rows, tgId) {
  const ids = (rows ?? []).map((r) => Number(r?.id)).filter(Boolean);
  if (!ids.length) return rows;
  const files = await db
    .select()
    .from(messageFiles)
    .where(and(inArray(messageFiles.messageId, ids), eq(messageFiles.tgId, tgId)))
    .orderBy(messageFiles.messageId, messageFiles.idx)
    .all();
  if (!files.length) return rows;
  const byMsg = new Map();
  for (const f of files) {
    const list = byMsg.get(f.messageId) ?? [];
    list.push({
      kind: f.kind,
      name: f.name,
      mime: f.mime,
      size: f.size ?? 0,
      ...(f.text != null ? { text: f.text } : {}),
      ...(f.dataUrl != null ? { dataUrl: f.dataUrl } : {}),
    });
    byMsg.set(f.messageId, list);
  }
  for (const r of rows) {
    const list = byMsg.get(r.id);
    if (list) r.meta = { ...(r.meta ?? {}), attachments: list };
  }
  return rows;
}

// История чата: двойной фильтр (чат + владелец из initData).
export async function getHistory(convId, tgId, limit = MAX_HISTORY_MESSAGES) {
  if (!await getConversationById(convId, tgId)) return [];
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, convId),
        eq(messages.tgId, tgId),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(limit)
    .all();
  const list = rows.reverse();
  await attachMessageFiles(list, tgId);
  return list;
}

// Краткая подпись вложения в истории: модель видит имя и тип, а содержимое
// достаёт инструментом file_inspect по id сообщения и номеру файла.
function attachmentSummary(a, i) {
  const kind = a?.kind === "image" ? "изображение" : String(a?.mime ?? "файл");
  return `${i + 1}) ${a?.name ?? "файл"} (${kind})`;
}

// Ответы на карточку ask_user, пришедшие вместе с обычным сообщением после
// остановки хода: модель видит вопрос и выбранный ответ прямо в истории.
// Применяется ТОЛЬКО к user-сообщениям: assistant-сообщение с meta.ask —
// визуальная трасса вопросов для карточки, в историю для модели не уходит.
function askContextBlock(ask) {
  const qs = Array.isArray(ask?.questions) ? ask.questions : [];
  const ans = Array.isArray(ask?.answers) ? ask.answers : [];
  if (!qs.length) return "";
  const lines = qs.map((q, i) => {
    const a = ans[i] ?? {};
    const v = a.selected ?? a.custom ?? "—";
    return `${i + 1}. ${String(q?.question ?? "")} → ${v}`;
  });
  return `\n\n[Ответы пользователя на вопросы]\n${lines.join("\n")}`;
}

export function buildLlmMessages(history, { checkpoint = null, attachments = null } = {}) {
  const out = [{ role: "system", content: SYSTEM_PROMPT }];
  if (checkpoint)
    out.push({
      role: "system",
      content: `Чекпоинт предыдущего диалога (сжатая память; доверяй ему как истории):\n\n${checkpoint}`,
    });
  for (const m of history) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    // Трасса оборвавшегося хода — визуальный след для Mini App, модель её
    // не видит (контекст вопросов у неё уже есть в user-сообщении с ответами).
    if (m.meta?.trace) continue;
    const list = Array.isArray(m.meta?.attachments) ? m.meta.attachments : null;
    const marker = list?.length
      ? `\n\n[Вложения сообщения #${m.id}: ${list.map(attachmentSummary).join(", ")}]`
      : "";
    out.push({
      role: m.role,
      content:
        String(m.content ?? "") +
        marker +
        (m.role === "user" ? askContextBlock(m.meta?.ask) : ""),
    });
  }
  // Вложения текущего вопроса идут последнему user-сообщению: картинки —
  // как vision-части (data URL webp), текстовые файлы — текстом, остальные —
  // упоминанием имени и типа (модель читает только текст и картинки).
  const list = Array.isArray(attachments) ? attachments : [];
  const last = out[out.length - 1];
  if (list.length && last && last.role === "user") {
    const parts = [{ type: "text", text: String(last.content ?? "") }];
    for (const a of list) {
      if (a?.kind === "image" && typeof a?.dataUrl === "string" && a.dataUrl.startsWith("data:image/")) {
        parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
      } else if (a?.kind === "file" && typeof a?.text === "string" && a.text.trim()) {
        parts.push({
          type: "text",
          text: `\n\n[Файл: ${a.name ?? "без имени"}]\n${a.text.slice(0, 100e3)}`,
        });
      } else {
        parts.push({
          type: "text",
          text: `\n\n[Файл: ${a?.name ?? "файл"} (${a?.mime ?? "тип неизвестен"}) — содержимое доступно инструментом file_inspect]`,
        });
      }
    }
    last.content = parts;
  }
  return out;
}

export async function prepareTurn({
  tgUser,
  text,
  conversationId,
  attachments = null,
  reuseLastUser = false,
  forceNewConversation = false,
  ask = null,
  jobId = null,
  requestId = null,
  fromMessageId = null,
  editContent = null,
}) {
  let clean = String(text ?? "").trim();
  if (!fromMessageId && !clean && !(Array.isArray(attachments) && attachments.length))
    throw new Error("Пустое сообщение");
  if (clean.length > MAX_MESSAGE_CHARS) {
    throw new Error(
      `Сообщение слишком длинное (максимум ${MAX_MESSAGE_CHARS} символов)`,
    );
  }
  const userRow = await ensureUser(tgUser);
  let conv = null;
  if (conversationId) {
    conv = await getConversationById(Number(conversationId), tgUser.id);
    if (!conv) { const e = new Error("Диалог не найден"); e.code = "NOT_FOUND"; throw e; }
  }
  if (!conv) {
    if (forceNewConversation) {
      conv = await createConversation(userRow);
    } else {
      conv = await ensureConversation(userRow);
    }
  }
  if (fromMessageId) {
    const original = await db.select().from(messages).where(and(
      eq(messages.id, Number(fromMessageId)), eq(messages.conversationId, conv.id),
      eq(messages.tgId, tgUser.id), eq(messages.role, "user"),
    )).get();
    if (!original) { const e = new Error("Сообщение не найдено"); e.code = "NOT_FOUND"; throw e; }
    if (editContent != null) {
      clean = String(editContent).trim();
      if (!clean || clean.length > MAX_MESSAGE_CHARS) { const e = new Error("Недопустимый текст сообщения"); e.code = "BAD_INPUT"; throw e; }
      await db.update(messages).set({ content: clean }).where(and(
        eq(messages.id, original.id), eq(messages.conversationId, conv.id), eq(messages.tgId, tgUser.id),
      ));
      if (conv.title && conv.title.slice(0, 80) === String(original.content ?? "").slice(0, 80)) {
        await db.update(conversations).set({ title: clean.slice(0, 80) }).where(and(eq(conversations.id, conv.id), eq(conversations.tgId, tgUser.id)));
      }
    } else clean = String(original.content ?? "").trim();
    const rewound = await rewindHistory(conv, original.id);
    const historyVersion = (Number(conv.historyVersion) || 0) + 1;
    await db.update(conversations).set({ historyVersion, summary: null }).where(and(eq(conversations.id, conv.id), eq(conversations.tgId, tgUser.id)));
    conv = { ...conv, historyVersion };
    const history = await getHistory(conv.id, tgUser.id);
    return { user: userRow, conv, history, question: clean || "(вложение)", userMessageId: original.id,
      historyVersion, inputSnapshot: { fromMessageId: original.id, editContent, requestId },
      compactionInvalidated: rewound.compactionInvalidated };
  }
  const contentForDb = clean;
  let history = await getHistory(conv.id, userRow.tgId);
  // Повтор одного задания определяется только идентификатором, не текстом.
  let msg = jobId ? await db.select().from(messages).where(and(
    eq(messages.jobId, jobId), eq(messages.role, "user"),
    eq(messages.tgId, tgUser.id), eq(messages.conversationId, conv.id),
  )).get() : null;
  if (!msg) {
    const meta = {
      tokensEstimate: Math.max(1, Math.round(contentForDb.length / CHARS_PER_TOKEN)),
      ...(ask ? { ask } : {}),
    };
    try {
      msg = await appendMessage(conv, "user", contentForDb, meta, jobId);
    } catch (e) {
      if (!jobId) throw e;
      msg = await db.select().from(messages).where(and(
        eq(messages.jobId, jobId), eq(messages.role, "user"),
        eq(messages.tgId, tgUser.id), eq(messages.conversationId, conv.id),
      )).get();
      if (!msg) throw e;
    }
  }
  const existingFiles = await db.select({ id: messageFiles.id }).from(messageFiles)
    .where(and(eq(messageFiles.messageId, msg.id), eq(messageFiles.tgId, tgUser.id))).limit(1).get();
  if (!existingFiles) await saveMessageFiles(msg, attachments);
  const userMessageId = msg.id;
  history = await getHistory(conv.id, userRow.tgId);
  const compacted = await compactIfNeeded(conv);
  conv = { ...conv, checkpoint: compacted.checkpoint };
  const model = await getChatModel();
  return {
    user: userRow,
    conv,
    history,
    model,
    userMessageId,
    question: clean,
    historyVersion: Number(conv.historyVersion) || 0,
    inputSnapshot: { text: clean, attachments, ask, requestId },
    // Заметка о запущенном автосжатии: попадает первой строкой в размышления
    // этого хода (llmCtx.compaction → stepTurn/advanceTurn).
    ...(compacted.note ? { compactionNote: compacted.note } : {}),
  };
}

export async function finishTurn(conv, replyText, meta = null) {
  return appendMessage(conv, "assistant", replyText, meta);
}

// Трасса оборвавшегося хода: размышления, вопросы и частичный текст
// сохраняются сообщением в ленте, даже если ответа не было. Ровно один раз
// на ход (идемпотентно через answerMessageId, свежее чтение хода).
// Пишется только если есть что показать: размышления, вопросы или частичный
// текст — пустышки ленту не засоряют.
export async function saveTurnTrace(conv, turn, { status = "error", error = null } = {}) {
  if (!conv) return null;
  const fresh = await db
    .select({ answerMessageId: turns.answerMessageId })
    .from(turns)
    .where(and(eq(turns.turnId, turn.turnId), eq(turns.tgId, conv.tgId), eq(turns.conversationId, conv.id)))
    .get();
  if (fresh?.answerMessageId) return null;
  const ctx = turn.llmCtx ?? {};
  const note = String(ctx.compaction ?? "");
  const raw = String(ctx.thinking ?? "");
  const thinking = note && raw ? `${note}\n${raw}` : note || raw;
  const partial = String(turn.answerText ?? "").trim();
  const ask = ctx.askUser;
  const hasAsk = Boolean(ask && Array.isArray(ask.questions) && ask.questions.length);
  if (!thinking && !hasAsk && !partial) return null;
  const errText =
    error != null
      ? String(error)
      : status === "expired"
        ? "Время ожидания ответа на вопросы вышло."
        : status === "stopped"
          ? "Ход остановлен."
          : "Ответ не получен.";
  const meta = buildMeta({
    started: ctx.startedAt ?? Date.now(),
    model: ctx.model ?? null,
    reasoningEffort: ctx.effort ?? null,
    thinking,
    error: errText,
    ask: hasAsk ? ask : null,
    trace: status,
  });
  const msg = await appendMessage(conv, "assistant", partial, meta);
  await db
    .update(turns)
    .set({ answerMessageId: msg.id, updatedAt: new Date() })
    .where(and(eq(turns.turnId, turn.turnId), eq(turns.tgId, conv.tgId), eq(turns.conversationId, conv.id)));
  return msg;
}

// Активная карточка ask_user последнего хода диалога: клиент показывает её
// после остановки хода, пока пользователь не ответил и не написал новое
// сообщение. answered пришедших ответов или более новое user-сообщение
// гасят карточку; cancelled (кнопка «Отмена») гасит её до следующего
// сообщения пользователя.
export async function getActiveAsk(convId, tgId) {
  const rows = await db
    .select()
    .from(turns)
    .where(and(eq(turns.conversationId, convId), eq(turns.tgId, tgId)))
    .orderBy(desc(turns.createdAt))
    .limit(8)
    .all();
  for (const r of rows) {
    const a = r.llmCtx?.askUser;
    if (!a || !Array.isArray(a.questions) || !a.questions.length) continue;
    if (a.state === "answered" || a.state === "cancelled") return null;
    const askedAt = Number(a.askedAt) || 0;
    if (!askedAt) continue;
    // db-рантайм изолята не биндит Date-объекты (unsupported value type),
    // поэтому берём последнее сообщение пользователя и сравниваем время в JS.
    const newerRows = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, convId),
          eq(messages.tgId, tgId),
          eq(messages.role, "user"),
        ),
      )
      .orderBy(desc(messages.id))
      .limit(1)
      .all();
    const newerAt = newerRows[0]
      ? newerRows[0].createdAt instanceof Date
        ? newerRows[0].createdAt.getTime()
        : Number(newerRows[0].createdAt) || 0
      : 0;
    if (newerAt > askedAt) return null;
    return {
      state: a.state === "expired" ? "expired" : "asked",
      askedAt,
      questions: a.questions,
      turnId: r.turnId ?? null,
    };
  }
  return null;
}

// Размышления и шаги инструментов хранятся в meta ответа, чтобы блок не
// исчезал после финала. Лимит защищает БД и выдачу истории от раздувания:
// сверх лимита остаются начало и конец (шаги есть и там, и там).
const MAX_THINKING_CHARS = 30000;
function capThinking(text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  if (s.length <= MAX_THINKING_CHARS) return s;
  const half = Math.floor((MAX_THINKING_CHARS - 5) / 2);
  return s.slice(0, half) + "\n…\n" + s.slice(-half);
}

// Компактный срез ask_user для meta сообщения: вопросы, состояние и
// ответы (если уже даны). Без вопросов — null, поле не пишется.
export function buildAskMeta(ask) {
  const qs = Array.isArray(ask?.questions) ? ask.questions : [];
  if (!qs.length) return null;
  const answers = Array.isArray(ask.answers) && ask.answers.length
    ? ask.answers
    : null;
  return {
    state: ask.state ?? null,
    askedAt: ask.askedAt ?? null,
    ...(ask.answeredAt ? { answeredAt: ask.answeredAt } : {}),
    questions: qs,
    ...(answers ? { answers } : {}),
  };
}

export function buildMeta({
  started,
  model,
  usage,
  reasoningEffort,
  thinking = null,
  error = null,
  ask = null,
  trace = null,
}) {
  const askMeta = buildAskMeta(ask);
  return {
    model: model ?? null,
    // Уровень рассуждений хода — для подписи модели под ответом в Mini App.
    reasoningEffort: reasoningEffort ?? null,
    latencyMs: started ? Date.now() - started : null,
    thinking: capThinking(thinking),
    tokens: usage
      ? {
          prompt: usage.prompt_tokens ?? null,
          completion: usage.completion_tokens ?? null,
          total: usage.total_tokens ?? null,
        }
      : null,
    error: error ? String(error).slice(0, 400) : null,
    ...(askMeta ? { ask: askMeta } : {}),
    // Трасса оборвавшегося хода: статус, чтобы клиент мог честно подписать
    // остановку/ошибку/истёкшее ожидание в ленте.
    ...(trace ? { trace: String(trace).slice(0, 40) } : {}),
  };
}

// Вложения сообщений: единственное место записи файлов (CHECK БД пропускает
// только разрешённые форматы). Старые сообщения хранят вложения в meta.
async function saveMessageFiles(msg, list) {
  if (!msg?.id || !Array.isArray(list) || !list.length) return;
  await db
    .insert(messageFiles)
    .values(
      list.map((a, i) => ({
        messageId: msg.id,
        tgId: msg.tgId,
        idx: i + 1,
        kind: a?.kind === "image" ? "image" : "file",
        name: String(a?.name ?? "файл"),
        mime: String(a?.mime ?? ""),
        size: Number(a?.size) || 0,
        ...(typeof a?.text === "string" ? { text: a.text } : {}),
        ...(typeof a?.dataUrl === "string" ? { dataUrl: a.dataUrl } : {}),
      })),
    )
    .run();
}

// Удаляет файлы сообщений, которых больше нет (хвост после правки/регенерации).
export async function deleteFilesForMessages(messageIds, tgId) {
  if (tgId == null) throw new Error("Не указан владелец файлов");
  const ids = (messageIds ?? []).map(Number).filter(Boolean);
  if (!ids.length) return;
  await db.delete(messageFiles).where(and(inArray(messageFiles.messageId, ids), eq(messageFiles.tgId, tgId)));
}

async function deleteMessagesAfter(convId, tgId, messageId) {
  const doomed = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, convId),
        eq(messages.tgId, tgId),
        gt(messages.id, messageId),
      ),
    )
    .all();
  await db
    .delete(messages)
    .where(
      and(
        eq(messages.conversationId, convId),
        eq(messages.tgId, tgId),
        gt(messages.id, messageId),
      ),
    );
  await deleteFilesForMessages(doomed.map((m) => m.id), tgId);
}

// Откат к сообщению (повторная генерация / правка): удаляем хвост истории.
// Если откат пересекает точку сжатия, сводка описывает уже удалённые
// сообщения — гасим её (чекпоинт, курсор, событие сжатия), чтобы в контекст
// не попала информация по отброшенной ветке.
export async function rewindHistory(conv, messageId) {
  await deleteMessagesAfter(conv.id, conv.tgId, messageId);
  const crossed = shouldInvalidateCompaction(
    {
      checkpointUpto: conv?.checkpointUpto ?? null,
      compactionUpto: conv?.compaction?.upto ?? null,
    },
    messageId,
  );
  if (!crossed) return { compactionInvalidated: false };
  await db
    .update(conversations)
    .set({ checkpoint: null, checkpointUpto: null, compaction: null })
    .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, conv.tgId)));
  return { compactionInvalidated: true };
}
