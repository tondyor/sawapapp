// Вложения композера. Разрешены ровно: изображения (сжимаются в WebP) и
// документы pdf, docx, xlsx, csv, txt, md. Всё остальное отклоняется здесь,
// на сервере (startTurn) и в БД (CHECK на messages.meta).
export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 8e6; // исходная картинка до 8 МБ
export const MAX_FILE_BYTES = 6e6; // бинарный документ (pdf/docx/xlsx) до 6 МБ
export const MAX_TEXT_FILE_BYTES = 8e6; // текстовый файл до 8 МБ
export const MAX_TEXT_FILE_CHARS = 150e3; // текстовый файл читается до этого размера
// Суммарный размер base64-данных вложений сообщения (сервер проверяет то же).
export const MAX_TOTAL_ATTACHMENT_CHARS = 16e6;

// Документы, которые можно прикреплять (accept в file-input + валидация).
export const DOC_ACCEPT = ".txt,.pdf,.docx,.xlsx,.csv,.md";
export const DOC_EXT = /\.(txt|pdf|docx|xlsx|csv|md)$/i;

// Эти читаем в текст (модель увидит содержимое), бинарные шлём как data URL.
const TEXT_LIKE = /\.(txt|csv|md)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i;

const MIME_BY_EXT = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
};

export function extOf(name) {
  return String(name ?? "").match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? "";
}

export function mimeForName(name) {
  return MIME_BY_EXT[extOf(name)] ?? "application/octet-stream";
}

export function totalAttachmentChars(list) {
  let sum = 0;
  for (const a of Array.isArray(list) ? list : []) {
    if (typeof a?.dataUrl === "string") sum += a.dataUrl.length;
    if (typeof a?.text === "string") sum += a.text.length;
  }
  return sum;
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(new Error("read fail"));
    r.readAsDataURL(blob);
  });
}

function readAsText(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(new Error("read fail"));
    r.readAsText(blob);
  });
}

// Любая картинка -> WebP: уменьшаем до maxDim по большей стороне.
// Если браузер не умеет кодировать WebP или не декодирует формат —
// возвращаем исходный файл как есть.
export async function imageToWebp(file, { maxDim = 1600, quality = 0.85 } = {}) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/webp", quality));
    if (!blob || blob.type !== "image/webp") throw new Error("no webp encoder");
    const dataUrl = await readAsDataUrl(blob);
    bitmap.close?.();
    const baseName = String(file.name ?? "photo").replace(/\.[a-z0-9]+$/i, "");
    return {
      kind: "image",
      name: `${baseName || "photo"}.webp`,
      mime: "image/webp",
      size: blob.size,
      dataUrl,
    };
  } catch (_) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error("too-big");
    const dataUrl = await readAsDataUrl(file);
    return {
      kind: "image",
      name: String(file.name ?? "photo"),
      mime: file.type || "image/*",
      size: file.size,
      dataUrl,
    };
  }
}

export async function fileToAttachment(file) {
  const name = String(file.name ?? "file");
  if (TEXT_LIKE.test(name)) {
    const text = await readAsText(file);
    return {
      kind: "file",
      name,
      mime: file.type || mimeForName(name),
      size: file.size,
      text: text.slice(0, MAX_TEXT_FILE_CHARS),
    };
  }
  const dataUrl = await readAsDataUrl(file);
  return {
    kind: "file",
    name,
    mime: file.type || mimeForName(name),
    size: file.size,
    dataUrl,
  };
}

// Точка входа: File -> вложение для отправки.
export async function toAttachment(file) {
  const name = String(file.name ?? "");
  const isImage =
    file.type?.startsWith("image/") || (!file.type && IMAGE_EXT.test(name));
  if (isImage) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error("too-big");
    return imageToWebp(file);
  }
  if (!DOC_EXT.test(name)) throw new Error("unsupported");
  if (TEXT_LIKE.test(name)) {
    if (file.size > MAX_TEXT_FILE_BYTES) throw new Error("too-big");
  } else if (file.size > MAX_FILE_BYTES) {
    throw new Error("too-big");
  }
  return fileToAttachment(file);
}
