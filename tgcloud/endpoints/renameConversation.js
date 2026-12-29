// Переименование диалога из шапки чата: только владелец, только не-пустое
// название той же длины, что сервер ставит автоматически.
import { db, EndpointError } from "sdk";
import { eq, and } from "sdk/db";
import { conversations } from "../schema.js";
import { getConversationById } from "../lib/chat.js";

export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const convId = Number(input?.conversationId);
  const title = String(input?.title ?? "").trim().slice(0, 80);
  if (!convId)
    throw new EndpointError("Не указан диалог", { code: "BAD_INPUT" });
  if (!title)
    throw new EndpointError("Укажите название диалога", { code: "BAD_INPUT" });
  const conv = await getConversationById(convId, tgUser.id);
  if (!conv) throw new EndpointError("Диалог не найден", { code: "NOT_FOUND" });
  await db
    .update(conversations)
    .set({ title, updatedAt: new Date() })
    .where(and(eq(conversations.id, conv.id), eq(conversations.tgId, tgUser.id)));
  return { ok: true, conversationId: conv.id, title };
}
