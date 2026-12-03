import { EndpointError } from "sdk";
import { startTurn } from "../lib/agent/turn.js";
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const messageId = Number(input?.messageId);
  const conversationId = Number(input?.conversationId);
  if (!messageId || !conversationId) {
    throw new EndpointError("messageId и conversationId обязательны", {
      code: "BAD_INPUT",
    });
  }
  try {
    return await startTurn({
      tgUser,
      conversationId,
      text: "",
      fromMessageId: messageId,
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    throw e;
  }
}
