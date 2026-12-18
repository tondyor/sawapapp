import { EndpointError } from "sdk";
import { cancelAsk, cancelAskForConversation } from "../lib/agent/turn.js";

// Отмена карточки вопросов («Отмена» на карточке): ход останавливается,
// вопрос помечается cancelled и больше не показывается — до следующего
// сообщения пользователя. Принимает turnId (точный ход) либо conversationId
// (сервер сам находит последний ход чата с открытым вопросом).
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const turnId = String(input?.turnId ?? "").trim();
  const conversationId = Number(input?.conversationId);
  try {
    if (turnId) return await cancelAsk({ turnId, tgId: tgUser.id });
    if (Number.isFinite(conversationId) && conversationId > 0) {
      return await cancelAskForConversation({
        conversationId,
        tgId: tgUser.id,
      });
    }
    throw new EndpointError("Нужен turnId или conversationId", {
      code: "BAD_INPUT",
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    throw e;
  }
}
