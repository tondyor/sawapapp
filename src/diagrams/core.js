// Ядро SVG-визуализаций SAWAP: чистые хелперы без React и DOM.
// Рендерер получает разобранный spec и возвращает строку <svg …>.

export class DiagramError extends Error {}

export const W = 640;

export const COL = {
  ink: "#0f172a",
  text: "#1e293b",
  sub: "#334155",
  mut: "#64748b",
  faint: "#94a3b8",
  line: "#e2e8f0",
  line2: "#cbd5e1",
  panel: "#f8fafc",
  soft: "#f1f5f9",
  blue: "#2563eb",
  blueDark: "#184099",
  blueMid: "#5b8af0",
  blueLight: "#92b1f5",
  bluePale: "#dce6fc",
  blueWash: "#eef3fe",
  teal: "#0891b2",
  tealLight: "#5cb6cc",
  slate: "#64748b",
  amber: "#f59e0b",
  amberDark: "#9f6707",
  red: "#dc2626",
  green: "#137a5f",
  greenBg: "#e2f7f0",
  redBg: "#fee8ec",
  redText: "#a93752",
  white: "#ffffff",
};

export const PALETTE = [
  "#2563eb",
  "#0891b2",
  "#92b1f5",
  "#5b8af0",
  "#46adc5",
  "#b2bac5",
  "#7a9ff3",
  "#62abbf",
];

const R1 = (x) => Math.round(x * 10) / 10;
const R2 = (x) => Math.round(x * 100) / 100;

export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

// Число без лишних нулей: 2.232, 18, 1.5. Без группировки разрядов.
export function fmt(v, decimals = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  let d = decimals;
  if (abs >= 1000) d = Math.min(decimals, 1);
  const s = Number(n.toFixed(d)).toString();
  return s === "-0" ? "0" : s;
}

export function fmtSigned(v, decimals = 2) {
  const n = Number(v);
  const s = fmt(Math.abs(n), decimals);
  return (n > 0 ? "+" : n < 0 ? "−" : "") + s;
}

// Число с группировкой разрядов (1,240), без лишних нулей в дробной части.
export function fmtGroup(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const [intPart, fracPart] = Math.abs(n).toString().split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (n < 0 ? "-" : "") + grouped + (fracPart ? "." + fracPart : "");
}

// Ширина строки в пикселях: приближение по категориям символов.
export function textW(s, size) {
  let w = 0;
  for (const ch of String(s ?? "")) {
    if (ch === " ") w += 0.28;
    else if (/[ilI1.,:;'!|]/.test(ch)) w += 0.3;
    else if (/[mwMW]/.test(ch)) w += 0.86;
    else if (/[A-ZА-ЯЁ]/.test(ch)) w += 0.68;
    else if (/[0-9]/.test(ch)) w += 0.58;
    else w += 0.56;
  }
  return w * size;
}

// Перенос по словам под ширину в пикселях; лишнее обрезается многоточием.
export function wrapText(s, maxWidth, size, maxLines = 2) {
  const words = String(s ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [];
  let cur = "";
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const cand = cur ? cur + " " + w : w;
    if (textW(cand, size) <= maxWidth) {
      cur = cand;
      i++;
      continue;
    }
    if (cur) {
      lines.push(cur);
      cur = "";
      if (lines.length === maxLines) break;
      continue;
    }
    // Одно длинное слово: режем по символам.
    let part = "";
    for (const ch of w) {
      if (textW(part + ch, size) > maxWidth && part) break;
      part += ch;
    }
    lines.push(part);
    const rest = w.slice(part.length);
    if (rest) words[i] = rest;
    else i++;
    if (lines.length === maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines) {
    let consumed = lines.join(" ");
    if (consumed.length < String(s).trim().length) {
      let last = lines[maxLines - 1];
      while (last.length > 1 && textW(last + "…", size) > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = last.trimEnd() + "…";
    }
  }
  return lines;
}

export function fitSize(s, maxWidth, base, min = 9) {
  const w = textW(s, base);
  if (w <= maxWidth) return base;
  return Math.max(min, Math.floor((base * maxWidth) / w));
}

// --- SVG-примитивы ---

export function T(
  x,
  y,
  str,
  { size = 12, fill = COL.text, anchor = "start", weight = 400, opacity = 1, ls = 0 } = {},
) {
  return (
    `<text x="${R1(x)}" y="${R1(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}"` +
    (anchor !== "start" ? ` text-anchor="${anchor}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (ls ? ` letter-spacing="${ls}"` : "") +
    `>${esc(str)}</text>`
  );
}

export function Rc(x, y, w, h, { rx = 0, fill = "none", stroke = "", sw = 1, opacity = 1, dash = "" } = {}) {
  return (
    `<rect x="${R1(x)}" y="${R1(y)}" width="${R1(Math.max(0, w))}" height="${R1(Math.max(0, h))}"` +
    (rx ? ` rx="${R1(rx)}"` : "") +
    ` fill="${fill}"` +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    `/>`
  );
}

export function Ln(x1, y1, x2, y2, { stroke = COL.line, sw = 1, dash = "", opacity = 1, cap = "round" } = {}) {
  return (
    `<line x1="${R1(x1)}" y1="${R1(y1)}" x2="${R1(x2)}" y2="${R1(y2)}" stroke="${stroke}" stroke-width="${sw}"` +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (cap ? ` stroke-linecap="${cap}"` : "") +
    `/>`
  );
}

export function Ci(cx, cy, r, { fill = "none", stroke = "", sw = 1, opacity = 1, dash = "" } = {}) {
  return (
    `<circle cx="${R1(cx)}" cy="${R1(cy)}" r="${R1(Math.max(0, r))}" fill="${fill}"` +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    `/>`
  );
}

export function Ell(cx, cy, rx, ry, { fill = "none", stroke = "", sw = 1, opacity = 1, dash = "" } = {}) {
  return (
    `<ellipse cx="${R1(cx)}" cy="${R1(cy)}" rx="${R1(Math.max(0, rx))}" ry="${R1(Math.max(0, ry))}" fill="${fill}"` +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    `/>`
  );
}

export function Pt(
  d,
  { fill = "none", stroke = "", sw = 1, opacity = 1, dash = "", cap = "round", join = "round" } = {},
) {
  return (
    `<path d="${d}" fill="${fill}"` +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}" stroke-linecap="${cap}" stroke-linejoin="${join}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    (dash ? ` stroke-dasharray="${dash}"` : "") +
    `/>`
  );
}

export function Poly(points, { fill = "none", stroke = "", sw = 1, opacity = 1, join = "round" } = {}) {
  const pts = Array.isArray(points) ? points.map(([x, y]) => `${R1(x)},${R1(y)}`).join(" ") : String(points);
  return (
    `<polygon points="${pts}" fill="${fill}"` +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="${join}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    `/>`
  );
}

export function G(inner, transform = "", opacity = 1) {
  return (
    `<g` +
    (transform ? ` transform="${transform}"` : "") +
    (opacity !== 1 ? ` opacity="${opacity}"` : "") +
    `>${inner}</g>`
  );
}

// Стрелка-треугольник от (x1,y1) к (x2,y2) с наконечником у конца.
export function arrowLine(x1, y1, x2, y2, { stroke = COL.blue, sw = 1.4, head = 5, dash = "" } = {}) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const bx = x2 - Math.cos(ang) * head;
  const by = y2 - Math.sin(ang) * head;
  const p1x = bx + Math.cos(ang + Math.PI / 2) * head * 0.55;
  const p1y = by + Math.sin(ang + Math.PI / 2) * head * 0.55;
  const p2x = bx - Math.cos(ang + Math.PI / 2) * head * 0.55;
  const p2y = by - Math.sin(ang + Math.PI / 2) * head * 0.55;
  return (
    Ln(x1, y1, bx, by, { stroke, sw, dash }) +
    Poly([[x2, y2], [p1x, p1y], [p2x, p2y]], { fill: stroke })
  );
}

// Плашка со скруглёнными углами и текстом по центру.
export function pill(x, y, w, h, label, { fill = COL.blueWash, stroke = "", color = COL.blue, size = 10, weight = 700 } = {}) {
  return (
    Rc(x, y, w, h, { rx: h / 2, fill, stroke, sw: 1 }) +
    T(x + w / 2, y + h / 2 + size * 0.35, label, { size, weight, fill: color, anchor: "middle" })
  );
}

// --- Валидация spec (терпимая к лишним полям, строгая к отсутствию нужного) ---

export function str(v, fallback = "", max = 160) {
  const s = String(v ?? "").trim();
  return (s || fallback).slice(0, max);
}

export function reqStr(v, what, max = 80) {
  const s = String(v ?? "").trim();
  if (!s) throw new DiagramError(`Не заполнено поле ${what}`);
  return s.slice(0, max);
}

export function num(v, what, { min = -Infinity, max = Infinity, fallback = undefined, optional = false } = {}) {
  if (v == null || v === "") {
    if (optional) return fallback;
    throw new DiagramError(`Не заполнено поле ${what}`);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new DiagramError(`Поле ${what} должно быть числом`);
  if (n < min || n > max) throw new DiagramError(`Поле ${what} вне диапазона ${min}…${max}`);
  return n;
}

export function arr(v, what, min = 0, max = 64) {
  if (!Array.isArray(v)) throw new DiagramError(`Поле ${what} должно быть массивом`);
  if (v.length < min) throw new DiagramError(`В поле ${what} нужно минимум ${min} элем.`);
  return v.slice(0, max);
}

export function obj(v, what) {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new DiagramError(`Поле ${what} должно быть объектом`);
  return v;
}

// --- Каркас карточки: белый фон, заголовок, подзаголовок, тело ---

export function svgDoc(w, h, inner) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${R1(w)} ${R1(h)}" class="d-svg" role="img">` +
    inner +
    `</svg>`
  );
}

export function card(spec, bodyH, body, { W: width = W, pad = 22, bodyTop = null } = {}) {
  const title = str(spec?.title, "", 120);
  const subtext = str(spec?.subtext, "", 180);
  const innerW = width - pad * 2;
  let y = 0;
  let head = "";
  if (title) {
    const size = fitSize(title, innerW, 21, 14);
    y = 34;
    head += T(pad, y, title, { size, weight: 700, fill: COL.ink });
  }
  if (subtext) {
    const size = fitSize(subtext, innerW, 12.5, 9.5);
    y += title ? 21 : 14;
    head += T(pad, y, subtext, { size, weight: 400, fill: COL.mut });
  }
  const startY = bodyTop ?? (y ? y + 16 : 16);
  const totalH = startY + bodyH + 16;
  const bodyG = body ? `<g transform="translate(0 ${R1(startY)})">${body}</g>` : "";
  return svgDoc(
    width,
    totalH,
    Rc(0, 0, width, totalH, { fill: COL.white }) + head + bodyG,
  );
}

export { R1, R2 };
