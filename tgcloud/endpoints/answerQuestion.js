import { EndpointError } from "sdk";
import { answerQuestion } from "../lib/agent/turn.js";
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const turnId = String(input?.turnId ?? "");
  if (!turnId)
    throw new EndpointError("turnId обязателен", { code: "BAD_TURN" });
  try {
    return await answerQuestion({
      turnId,
      tgId: tgUser.id,
      nonce: typeof input?.nonce === "string" ? input.nonce : null,
      answers: input?.answers,
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    throw e;
  }
}
