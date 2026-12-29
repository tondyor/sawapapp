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
      requestId: input?.requestId,
      conversationId,
      text: "",
      fromMessageId: messageId,
      // Тот же выбор модели/уровня, что у обычного хода (значок «S»).
      model: typeof input?.model === "string" ? input.model.slice(0, 120) : undefined,
      effort: typeof input?.effort === "string" ? input.effort.slice(0, 20) : undefined,
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    throw e;
  }
}
