// Диагностика .env: кодировка, структура, имена ключей и длины значений.
// Значения НЕ печатаются — только их длины.
import { readFileSync } from "node:fs";

const b = readFileSync(".env");
console.log("bytes:", b.length);
console.log(
  "первые байты (BOM?):",
  [...b.slice(0, 3)].map((x) => x.toString(16).padStart(2, "0")).join(" "),
);

let t;
if (b[0] === 0xff && b[1] === 0xfe) {
  t = b.toString("utf16le");
  console.log("кодировка: UTF-16 LE (BOM) — Windows-блокнот пересохранил файл");
} else if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
  t = b.toString("utf8").replace(/^\uFEFF/, "");
  console.log("кодировка: UTF-8 c BOM");
} else {
  t = b.toString("utf8");
  console.log("кодировка: UTF-8 (без BOM)");
}

const nulls = (t.match(/\u0000/g) || []).length;
console.log("null-символов:", nulls);
t = t.replace(/\u0000/g, "");

let n = 0;
t.split(/\r?\n/).forEach((l, i) => {
  const s = l.trim();
  if (!s || s.startsWith("#")) return;
  n++;
  const eq = s.indexOf("=");
  if (eq <= 0) {
    console.log(`строка ${i + 1}: БЕЗ "=" → ${JSON.stringify(s.slice(0, 24))}`);
    return;
  }
  const k = s.slice(0, eq).trim();
  const v = s
    .slice(eq + 1)
    .trim()
    .replace(/^["']+|["']+$/g, "");
  console.log(`строка ${i + 1}: ${k} → длина значения ${v.length}`);
});
console.log("ключевых строк всего:", n);
