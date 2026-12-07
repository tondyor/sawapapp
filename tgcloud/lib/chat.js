// Память диалога: пользователи (данные из initData), чаты, сообщения.
// Все чтения сообщений фильтруются по tg_id из initData — доступ к чужим
// перепискам запрещён на уровне запросов. Сжатие длинной истории (чекпоинт)
// выполняется телефоном в фоне, ход оно не блокирует.
import { db } from "sdk";
import { eq, and, desc, gt } from "sdk/db";
import { users, conversations, messages } from "../schema.js";
import {
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_CHARS,
  SYSTEM_PROMPT,
} from "./config.js";
import { getChatModel } from "./nvidia.js";
import { sendTaskAsync } from "./relay.js";

// Сжатие истории — только у самого окна моделей (1M): отдельный лимит 250k
// убран, индикатор контекста в Mini App считается от полного окна.
const COMPACT_TOKEN_LIMIT = 1e6;
const CHARS_PER_TOKEN = 4;

export function estimateHistoryTokens(rows) {
  let chars = 0;
  for (const m of rows ?? []) chars += String(m?.content ?? "").length;
  return Math.round(chars / CHARS_PER_TOKEN);
}

const CHECKPOINT_PROMPT = [
  "Ты — модуль сжатия контекста чата. Сожми историю диалога в чекпоинт по шаблону ниже.",
  "Формат ответа — строго:",
  "<conversation-checkpoint>",
  "... краткое резюме: факты, имена, числа, решения, договорённости, незакрытые вопросы ...",
  "</conversation-checkpoint>",
  "Сохрани всё значимое для продолжения диалога. Без вступлений и пояснений.",
].join("\n");

// Сжатие истории выполняет телефон (модель не вызывается из изолята):
// задание уходит вебхуком, результат телефон вернёт колбэком, чекпоинт
// сохранится к следующему ходу.
export async function compactIfNeeded(conv) {
  const base = {
    checkpoint: conv?.checkpoint ?? null,
    compacted: false,
    estimate: 0,
  };
  if (!conv?.id) return base;
  const rows = await db
    .select({ content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, conv.id))
    .all();
  const estimate = estimateHistoryTokens(rows);
  base.estimate = estimate;
  if (estimate <= COMPACT_TOKEN_LIMIT) return base;
  try {
    const model = await getChatModel();
    const body = rows
      .map(
        (m) =>
          `${m.role === "user" ? "Пользователь" : "Ассистент"}: ${String(m.content ?? "").slice(0, 1500)}`,
      )
      .join("\n");
    await sendTaskAsync({
      type: "llm",
      turnId: null,
      kind: "checkpoint",
      ingest: "none",
      convId: conv.id,
      model,
      messages: [
        { role: "system", content: CHECKPOINT_PROMPT },
        { role: "user", content: body.slice(0, 120e3) },
      ],
      opts: { temperature: 0.2, maxTokens: 3e3, reasoningEffort: "low" },
    });
    return { ...base, compacted: "queued" };
  } catch (_) {
    return base;
  }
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
    await db.update(users).set(patch).where(eq(users.id, existing.id));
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
    .where(eq(conversations.tgId, userRow.tgId))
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
    .where(eq(conversations.id, convId))
    .get();
  if (!conv || conv.tgId !== tgId) return null;
  return conv;
}

export async function appendMessage(conv, role, content, meta = null) {
  const [m] = await db
    .insert(messages)
    .values({
      tgId: conv.tgId,
      conversationId: conv.id,
      role,
      content,
      ...(meta ? { meta } : {}),
    })
    .returning();
  const patch = { updatedAt: new Date() };
  if (role === "user" && (!conv.title || conv.title === "Новый диалог"))
    patch.title = content.slice(0, 80);
  await db
    .update(conversations)
    .set(patch)
    .where(eq(conversations.id, conv.id));
  return m;
}

// История чата: двойной фильтр (чат + владелец из initData).
export async function getHistory(convId, tgId, limit = MAX_HISTORY_MESSAGES) {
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
  return rows.reverse();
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
    out.push({ role: m.role, content: m.content ?? "" });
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
          text: `\n\n[Вложение: ${a?.name ?? "файл"} (${a?.mime ?? "тип неизвестен"})]`,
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
}) {
  const clean = String(text ?? "").trim();
  if (!clean && !(Array.isArray(attachments) && attachments.length))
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
  }
  if (!conv) {
    if (forceNewConversation) {
      conv = await createConversation(userRow);
    } else {
      conv = await ensureConversation(userRow);
    }
  }
  const contentForDb = clean;
  let history = await getHistory(conv.id, userRow.tgId);
  const last = history[history.length - 1];
  const ts =
    last?.createdAt instanceof Date
      ? last.createdAt.getTime()
      : Number(last?.createdAt) || 0;
  const fresh = last && last.role === "user" && Date.now() - ts < 5 * 60 * 1e3;
  const sameText = String(last?.content ?? "").trim() === contentForDb;
  if (!(reuseLastUser && fresh && sameText)) {
    // В каждом сообщении хранится его размер (оценка токенов) — для будущей
    // разбивки контекста; у ответов ассистента — реальный usage от API.
    const meta = {
      tokensEstimate: Math.max(1, Math.round(contentForDb.length / CHARS_PER_TOKEN)),
      ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
    };
    await appendMessage(conv, "user", contentForDb, meta);
    history = await getHistory(conv.id, userRow.tgId);
  }
  const compacted = await compactIfNeeded(conv);
  conv = { ...conv, checkpoint: compacted.checkpoint };
  const model = await getChatModel();
  return { user: userRow, conv, history, model };
}

export async function finishTurn(conv, replyText, meta = null) {
  return appendMessage(conv, "assistant", replyText, meta);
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

export function buildMeta({
  started,
  model,
  usage,
  reasoningEffort,
  thinking = null,
  error = null,
}) {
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
  };
}

export async function deleteMessagesAfter(convId, tgId, messageId) {
  await db
    .delete(messages)
    .where(
      and(
        eq(messages.conversationId, convId),
        eq(messages.tgId, tgId),
        gt(messages.id, messageId),
      ),
    );
}
