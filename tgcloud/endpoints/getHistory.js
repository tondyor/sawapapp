import { db, EndpointError } from "sdk";
import { eq } from "sdk/db";
import { conversations } from "../schema.js";
import {
  getConversationById,
  getHistory,
  ensureUser,
  latestConversation,
} from "../lib/chat.js";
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
  return {
    conversationId: conv.id,
    title: conv.title,
    messages: history.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      meta: m.meta ?? null,
      createdAt: m.createdAt,
    })),
  };
}
