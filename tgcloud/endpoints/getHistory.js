import { db, EndpointError } from "sdk";
import { eq } from "sdk/db";
import { conversations } from "../schema.js";
import {
  getConversationById,
  getHistory,
  ensureUser,
  latestConversation,
  estimateHistoryTokens,
} from "../lib/chat.js";
import { SYSTEM_PROMPT } from "../lib/config.js";

export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const userRow = await ensureUser(tgUser);
  let conv = null;
  if (input?.conversationId) {
    conv = await getConversationById(Number(input.conversationId), tgUser.id);
    if (!conv)
      throw new EndpointError("Диалог не найден", { code: "NOT_FOUND" });
  } else {
    conv = await latestConversation(userRow);
  }
  if (!conv) {
    return {
      conversationId: null,
      title: null,
      messages: [],
    };
  }
  const history = await getHistory(conv.id, tgUser.id, 100);
  // Текущий размер контекста диалога: реальный prompt последнего ответа
  // (API вернул точное число — системный промпт + история + вложения).
  // Пока ответов не было — оценка по символам с пометкой isEstimate.
  let tokens = null;
  let isEstimate = false;
  for (let i = history.length - 1; i >= 0; i--) {
    const p = history[i]?.meta?.tokens?.prompt;
    if (typeof p === "number" && p > 0) {
      tokens = p;
      break;
    }
  }
  if (tokens == null) {
    tokens =
      estimateHistoryTokens(history) +
      Math.round(String(SYSTEM_PROMPT).length / 4);
    isEstimate = true;
  }
  return {
    conversationId: conv.id,
    title: conv.title,
    context: { tokens, isEstimate },
    messages: history.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      meta: m.meta ?? null,
      // Drizzle отдаёт Date (режим timestamp_ms), а через границу изолята
      // он приходит пустым объектом. Клиенту нужны миллисекунды.
      createdAt:
        m.createdAt instanceof Date
          ? m.createdAt.getTime()
          : typeof m.createdAt === "number"
            ? m.createdAt
            : Date.parse(m.createdAt) || null,
    })),
  };
}
