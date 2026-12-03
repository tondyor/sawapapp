import { EndpointError } from "sdk";
import { startTurn } from "../lib/agent/turn.js";

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_CHARS = 9e6; // base64-данные: ~8 МБ двоичных на вложение

export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const text = String(input?.text ?? "").trim();
  if (!text && !Array.isArray(input?.attachments))
    throw new EndpointError("Пустое сообщение", { code: "EMPTY_MESSAGE" });
  // Вложения: картинки (webp data URL) и файлы (текст или только метаданные).
  let attachments = null;
  if (Array.isArray(input?.attachments) && input.attachments.length) {
    if (input.attachments.length > MAX_ATTACHMENTS)
      throw new EndpointError("Слишком много вложений", { code: "TOO_MANY_ATTACHMENTS" });
    attachments = input.attachments.map((a) => ({
      kind: String(a?.kind ?? "file").slice(0, 10),
      name: String(a?.name ?? "").slice(0, 200),
      mime: String(a?.mime ?? "").slice(0, 100),
      size: Number(a?.size) || 0,
      ...(typeof a?.dataUrl === "string" && a.dataUrl.length <= MAX_ATTACHMENT_CHARS
        ? { dataUrl: a.dataUrl }
        : {}),
      ...(typeof a?.text === "string" ? { text: a.text.slice(0, 200e3) } : {}),
    }));
    const oversize = attachments.find(
      (a) => a.dataUrl && a.dataUrl.length > MAX_ATTACHMENT_CHARS,
    );
    if (oversize)
      throw new EndpointError("Вложение слишком большое", { code: "ATTACHMENT_TOO_BIG" });
  }
  try {
    return await startTurn({
      tgUser,
      text,
      conversationId: input?.conversationId,
      attachments,
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    if (m.includes("лишком длинное"))
      throw new EndpointError(m, { code: "TOO_LONG" });
    throw e;
  }
}
