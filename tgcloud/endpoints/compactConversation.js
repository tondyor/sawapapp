import { EndpointError } from "sdk";
import { getConversationById, requestCheckpoint } from "../lib/chat.js";

// Плагин «Сжать диалог» (меню «+» → Плагины): ручная компактизация истории
// текущего чата. Та же механика, что и автосжатие харнеса, но по прямой
// команде пользователя — без порога 600k. Владелец чата проверяется
// по tg_id из initData, как во всех эндпоинтах.
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const convId = Number(input?.conversationId);
  if (!convId)
    throw new EndpointError("Не указан диалог", { code: "BAD_INPUT" });
  const conv = await getConversationById(convId, tgUser.id);
  if (!conv) throw new EndpointError("Диалог не найден", { code: "NOT_FOUND" });
  const r = await requestCheckpoint(conv);
  if (r.skipped === "running")
    return { ok: true, queued: false, reason: "running" };
  if (r.skipped === "empty")
    return { ok: true, queued: false, reason: "empty" };
  return { ok: true, queued: true, estimate: r.estimate ?? 0 };
}
