import { ensureUser, createConversation } from "../lib/chat.js";
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const userRow = await ensureUser(tgUser);
  const conv = await createConversation(userRow, "Новый диалог");
  return { conversationId: conv.id };
}
