import { sweepTurns } from "../lib/agent/turn.js";
// Один вызов продвигает все незавершённые ходы пользователя:
// параллельные чаты идут одновременно, закрытие Mini App их не останавливает.
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  return await sweepTurns({ tgId: tgUser.id });
}
