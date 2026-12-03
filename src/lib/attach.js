// Вложения композера: картинки автоматически конвертируются в WebP
// (лёгкий формат, в нём же хранятся и отправляются модели), файлы —
// только документы (txt, pdf, excel, word и т.п.).
export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 8e6; // исходная картинка до 8 МБ
export const MAX_FILE_BYTES = 8e6; // файл до 8 МБ
export const MAX_TEXT_FILE_CHARS = 150e3; // текстовый файл читаем целиком до этого размера

// Документы, которые можно прикреплять (accept в file-input + валидация).
export const DOC_ACCEPT = ".txt,.pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.rtf,.odt,.ppt,.pptx,.md,.log,.json";
export const DOC_EXT = /\.(txt|pdf|docx?|xlsx?|csv|tsv|rtf|odt|pptx?|md|log|json)$/i;

// Эти читаем в текст (модель увидит содержимое), остальные — метаданными.
const TEXT_LIKE = /\.(txt|csv|tsv|md|log|json)$/i;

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
  const isTextLike =
    file.type?.startsWith("text/") ||
    /json|csv/i.test(file.type ?? "") ||
    TEXT_LIKE.test(file.name ?? "");
  if (isTextLike && file.size <= MAX_TEXT_FILE_CHARS * 4) {
    try {
      const text = await readAsText(file);
      return {
        kind: "file",
        name: String(file.name ?? "file"),
        mime: file.type || "text/plain",
        size: file.size,
        text: text.slice(0, MAX_TEXT_FILE_CHARS),
      };
    } catch (_) {}
  }
  return {
    kind: "file",
    name: String(file.name ?? "file"),
    mime: file.type || "application/octet-stream",
    size: file.size,
  };
}

// Точка входа: File -> вложение для отправки.
export async function toAttachment(file) {
  if (file.type?.startsWith("image/")) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error("too-big");
    return imageToWebp(file);
  }
  if (file.size > MAX_FILE_BYTES) throw new Error("too-big");
  return fileToAttachment(file);
}
