import { EndpointError } from "sdk";
import { cancelAsk } from "../lib/agent/turn.js";

// Отмена карточки вопросов («Отмена» на карточке): ход останавливается,
// вопрос помечается cancelled и больше не показывается — до следующего
// сообщения пользователя.
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const turnId = String(input?.turnId ?? "");
  if (!turnId)
    throw new EndpointError("turnId обязателен", { code: "BAD_TURN" });
  try {
    return await cancelAsk({ turnId, tgId: tgUser.id });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    throw e;
  }
}
