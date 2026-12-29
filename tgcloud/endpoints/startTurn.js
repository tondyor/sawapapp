import { EndpointError } from "sdk";
import { startTurn } from "../lib/agent/turn.js";

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_CHARS = 8.4e6; // base64: 6 МБ двоичных на вложение
const MAX_TOTAL_ATTACHMENT_CHARS = 16e6; // сумма dataUrl+text на сообщение
// Документы, которые можно прикреплять (как и в клиенте attach.js):
// ровно pdf, docx, xlsx, csv, txt, md + изображения.
const DOC_EXT = /\.(txt|pdf|docx|xlsx|csv|md)$/i;
const BINARY_DOC_EXT = /\.(pdf|docx|xlsx)$/i;
const BAD_ATTACHMENT = (msg) =>
  new EndpointError(msg, { code: "BAD_ATTACHMENT" });

// Ответ на карточку вопросов, когда ход уже остановлен: приходит вместе с
// обычным сообщением и уходит модели как контекст (meta.ask), не отдельным ходом.
const MAX_ASK_QUESTIONS = 5;
function cleanAsk(raw) {
  if (!raw || typeof raw !== "object") return null;
  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .slice(0, MAX_ASK_QUESTIONS)
    .map((q) => ({
      header: String(q?.header ?? "").trim().slice(0, 60) || null,
      question: String(q?.question ?? "").trim().slice(0, 200),
      options: (Array.isArray(q?.options) ? q.options : [])
        .slice(0, 6)
        .map((o) => ({
          label: String(o?.label ?? "").trim().slice(0, 60),
          ...(String(o?.description ?? "").trim()
            ? { description: String(o.description).trim().slice(0, 200) }
            : {}),
        }))
        .filter((o) => o.label),
    }))
    .filter((q) => q.question);
  const answers = (Array.isArray(raw.answers) ? raw.answers : [])
    .slice(0, questions.length)
    .map((a) => ({
      ...(String(a?.selected ?? "").trim()
        ? { selected: String(a.selected).trim().slice(0, 60) }
        : {}),
      ...(String(a?.custom ?? "").trim()
        ? { custom: String(a.custom).trim().slice(0, 2000) }
        : {}),
    }));
  if (!questions.length || answers.length !== questions.length) return null;
  if (answers.some((a) => !a.selected && !a.custom)) return null;
  return { questions, answers };
}

export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  const text = String(input?.text ?? "").trim();
  if (!text && !Array.isArray(input?.attachments))
    throw new EndpointError("Пустое сообщение", { code: "EMPTY_MESSAGE" });
  // Вложения: картинки (webp data URL) и документы (txt, pdf, excel и т.п.).
  let attachments = null;
  if (Array.isArray(input?.attachments) && input.attachments.length) {
    if (input.attachments.length > MAX_ATTACHMENTS)
      throw new EndpointError("Слишком много вложений", { code: "TOO_MANY_ATTACHMENTS" });
    for (const a of input.attachments) {
      const kind = String(a?.kind ?? "file");
      const name = String(a?.name ?? "");
      const mime = String(a?.mime ?? "");
      const dataUrl = typeof a?.dataUrl === "string" ? a.dataUrl : "";
      if (typeof a?.text === "string" && a.text.length > 200e3)
        throw new EndpointError("Вложение слишком большое", { code: "ATTACHMENT_TOO_BIG" });
      if (dataUrl.length > MAX_ATTACHMENT_CHARS)
        throw new EndpointError("Вложение слишком большое", { code: "ATTACHMENT_TOO_BIG" });
      if (kind === "image") {
        if (!/^image\//i.test(mime) || !dataUrl.startsWith("data:image/"))
          throw BAD_ATTACHMENT("Это не изображение");
        continue;
      }
      if (kind !== "file") throw BAD_ATTACHMENT("Неизвестный тип вложения");
      if (!DOC_EXT.test(name))
        throw BAD_ATTACHMENT(
          "Такой файл прикрепить нельзя — поддерживаются pdf, docx, xlsx, csv, txt, md и изображения",
        );
      if (BINARY_DOC_EXT.test(name) && !/^data:[^,]*;base64,/i.test(dataUrl))
        throw BAD_ATTACHMENT("Файл не передан целиком");
    }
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
      (a) =>
        (a.dataUrl && a.dataUrl.length > MAX_ATTACHMENT_CHARS) ||
        (a.text && a.text.length > 200e3),
    );
    if (oversize)
      throw new EndpointError("Вложение слишком большое", { code: "ATTACHMENT_TOO_BIG" });
    const totalChars = attachments.reduce(
      (n, a) => n + (a.dataUrl?.length ?? 0) + (a.text?.length ?? 0),
      0,
    );
    if (totalChars > MAX_TOTAL_ATTACHMENT_CHARS)
      throw new EndpointError("Вложения слишком большие", { code: "ATTACHMENT_TOO_BIG" });
  }
  try {
    return await startTurn({
      tgUser,
      requestId: input?.requestId,
      text,
      conversationId: input?.conversationId,
      attachments,
      // Выбор из значка «S»: валидацию делает resolveSelection (turn.js).
      model: typeof input?.model === "string" ? input.model.slice(0, 120) : undefined,
      effort: typeof input?.effort === "string" ? input.effort.slice(0, 20) : undefined,
      ask: cleanAsk(input?.ask),
    });
  } catch (e) {
    const m = String(e?.message ?? e);
    if (e?.code) throw new EndpointError(m, { code: e.code });
    if (m.includes("лишком длинное"))
      throw new EndpointError(m, { code: "TOO_LONG" });
    throw e;
  }
}
