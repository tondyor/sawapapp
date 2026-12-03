import { EndpointError } from "sdk";
import { startTurn } from "../lib/agent/turn.js";
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const text = String(input?.text ?? "").trim();
  if (!text)
    throw new EndpointError("Пустое сообщение", { code: "EMPTY_MESSAGE" });
  try {
    return await startTurn({
      tgUser,
      text,
      conversationId: input?.conversationId,
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    if (m.includes("слишком длинное"))
      throw new EndpointError(m, { code: "TOO_LONG" });
    throw e;
  }
}
