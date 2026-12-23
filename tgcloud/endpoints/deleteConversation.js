import { db, EndpointError } from "sdk";
import { eq, and } from "sdk/db";
import { conversations, messages, turns } from "../schema.js";
import { deleteFilesForMessages, getConversationById } from "../lib/chat.js";
import { sendCancel } from "../lib/relay.js";

// Диалоги с активной генерацией нельзя удалять «просто так»: телефон продолжит
// писать токены в ход, которого больше нет. Перед удалением гасим живую
// генерацию (/cancel), удаляем ходы диалога (дочерние строки) и только потом
// сообщения, файлы и сам диалог.
const TERMINAL = ["done", "error", "stopped"];

export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const convId = Number(input?.conversationId);
  if (!convId)
    throw new EndpointError("Не указан диалог", { code: "BAD_INPUT" });
  const conv = await getConversationById(convId, tgUser.id);
  if (!conv) throw new EndpointError("Диалог не найден", { code: "NOT_FOUND" });
  // Активная генерация диалога отменяется на телефоне (терминальные ходы
  // уже не пишут токены — их гасить не нужно).
  const turnRows = await db
    .select({ turnId: turns.turnId, status: turns.status })
    .from(turns)
    .where(and(eq(turns.conversationId, conv.id), eq(turns.tgId, tgUser.id)))
    .all();
  for (const t of turnRows) {
    if (!TERMINAL.includes(t.status)) await sendCancel(t.turnId);
  }
  await db
    .delete(turns)
    .where(and(eq(turns.conversationId, conv.id), eq(turns.tgId, tgUser.id)));
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.conversationId, conv.id))
    .all();
  await db.delete(messages).where(eq(messages.conversationId, conv.id));
  await deleteFilesForMessages(rows.map((m) => m.id));
  await db.delete(conversations).where(eq(conversations.id, conv.id));
  return { ok: true, conversationId: conv.id };
}
