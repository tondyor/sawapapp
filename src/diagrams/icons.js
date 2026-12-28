// Крошечный набор линейных иконок в духе Tabler (24×24, stroke=currentColor).
// Неизвестный id получает нейтральную иконку-точку — визуализация не падает.

const P = {
  users: ["M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z", "M2.5 20a6.5 6.5 0 0 1 13 0", "M16 4.5a3 3 0 0 1 0 6", "M17.5 14.5a5.5 5.5 0 0 1 4 5.5"],
  world: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M3 12h18", "M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9Z"],
  bolt: ["M13 2 4 14h7l-1 8 9-12h-7l1-8Z"],
  shield: ["M12 3 4.5 6v6c0 4.4 3 7.7 7.5 9 4.5-1.3 7.5-4.6 7.5-9V6L12 3Z"],
  "shield-check": ["M12 3 4.5 6v6c0 4.4 3 7.7 7.5 9 4.5-1.3 7.5-4.6 7.5-9V6L12 3Z", "m8.8 12 2.2 2.2 4.2-4.4"],
  download: ["M12 3v12", "m7.5 10.5 4.5 4.5 4.5-4.5", "M4.5 20h15"],
  headset: ["M4 14v-2a8 8 0 0 1 16 0v2", "M4 14a2 2 0 0 1 2-2h1v6H6a2 2 0 0 1-2-2v-2Z", "M20 14a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2v-2Z", "M17 18a4 3 0 0 1-4 3h-2"],
  dollar: ["M12 3v18", "M16.5 7.5c-.8-1.5-2.4-2.3-4.5-2.3-2.5 0-4.4 1.3-4.4 3.4 0 4.6 9 2.2 9 6.8 0 2-1.8 3.6-4.6 3.6-2.3 0-4.1-.9-5-2.6"],
  cart: ["M3 4h2l2.2 10.2a1.5 1.5 0 0 0 1.5 1.2h8.5a1.5 1.5 0 0 0 1.5-1.1L20.5 8H6.2", "M9.5 20.5a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6Z", "M17.5 20.5a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6Z"],
  percent: ["M18.5 5.5 5.5 18.5", "M7.5 8.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "M16.5 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"],
  receipt: ["M6 3h12v18l-3-2-3 2-3-2-3 2V3Z", "M9 8h6", "M9 12h6"],
  truck: ["M2.5 6h11v10h-11V6Z", "M13.5 9H18l3 3.5V16h-7.5", "M7 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "M17.5 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"],
  "truck-return": ["M2.5 6h11v10h-11V6Z", "M13.5 9H18l3 3.5V16h-7.5", "M7 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "M17.5 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "m8.5 10.5-2 2 2 2", "M6.5 12.5h4"],
  smile: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M8.5 9.5h.01", "M15.5 9.5h.01", "M8 14.5c1 1.4 2.3 2.1 4 2.1s3-.7 4-2.1"],
  "credit-card": ["M3 6h18v12H3V6Z", "M3 10h18", "M7 15h3"],
  rocket: ["M12 3c3.5 1.5 5.5 5 5.5 9l3 3v3l-3.5-1.5c-1.2 1.4-2.5 2.4-5 3.5-2.5-1.1-3.8-2.1-5-3.5L3.5 18v-3l3-3C6.5 8 8.5 4.5 12 3Z", "M12 10.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z", "M9 17.5 6.5 20", "M15 17.5 17.5 20"],
  "door-exit": ["M6 3h12v18H6V3Z", "M10 12h8", "m15 9 3 3-3 3"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7v5l3.5 2"],
  radar: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 16.5a4.5 4.5 0 1 0 0-9", "M12 12 18 6"],
  target: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", "M12 12h.01"],
  search: ["M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "m15.5 15.5 5 5"],
  bulb: ["M9 18h6", "M10 21h4", "M8.5 14.5a6 6 0 1 1 7 0c-.9.7-1.5 1.4-1.5 2.5h-4c0-1.1-.6-1.8-1.5-2.5Z"],
  scale: ["M12 3v18", "M7 21h10", "M5 7h14", "M5 7 2.5 13a3 3 0 0 0 5 0L5 7Z", "M19 7l-2.5 6a3 3 0 0 0 5 0L19 7Z"],
  "circle-check": ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "m8 12.5 2.7 2.7L16 9.5"],
  refresh: ["M20 11a8 8 0 0 0-14.7-3.5L3 10", "M3 5v5h5", "M4 13a8 8 0 0 0 14.7 3.5L21 14", "M21 19v-5h-5"],
  calendar: ["M4 6h16v15H4V6Z", "M4 10h16", "M8 3v4", "M16 3v4"],
  "list-check": ["M9 6h11", "M9 12h11", "M9 18h11", "m3 6 1.5 1.5L7 5", "m3 12 1.5 1.5L7 11", "m3 18 1.5 1.5L7 17"],
  code: ["m8 7-5 5 5 5", "m16 7 5 5-5 5", "m14 4-4 16"],
  message: ["M4 5h16v12H9l-5 4V5Z", "M8 9h8", "M8 13h5"],
  presentation: ["M3 4h18v13H3V4Z", "M12 17v4", "M7 21l5-4 5 4", "m8 12 2.5-2.5 2 2L16 8"],
  adjustments: ["M4 7h10", "M18 7h2", "M14 4v6", "M4 17h2", "M10 17h10", "M8 14v6"],
  palette: ["M12 21a9 9 0 1 1 0-18c5 0 9 3.6 9 8 0 2.5-2 4-4.5 4H15c-1.4 0-2.5 1.1-2.5 2.5 0 .8.3 1.5.5 2-.3.3-.7.5-1 .5Z", "M7.5 11.5h.01", "M10 7.5h.01", "M15 8.5h.01"],
  "chart-bar": ["M4 20V10", "M10 20V4", "M16 20v-7", "M22 20H2"],
  briefcase: ["M3 8h18v12H3V8Z", "M9 8V5h6v3", "M3 13h18"],
  speaker: ["M4 9h4l5-4v14l-5-4H4V9Z", "M16.5 8.5a5 5 0 0 1 0 7", "M19 6a8.5 8.5 0 0 1 0 12"],
  coin: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M14.5 9.5c-.6-.8-1.5-1.2-2.5-1.2-1.6 0-2.8.8-2.8 2 0 2.8 5.6 1.4 5.6 4.2 0 1.3-1.2 2.1-2.8 2.1-1.1 0-2-.4-2.6-1.3", "M12 6.5v11"],
  leaf: ["M20 4C10 4 4 9 4 16c0 2 .7 3.3 2 4 6.5-.5 13.5-6.5 14-16Z", "M4 20C8 14 12 11 16 8"],
  "trend-up": ["m3 17 6-6 4 4 8-9", "M15 6h6v6"],
  "trend-down": ["m3 7 6 6 4-4 8 9", "M15 18h6v-6"],
  building: ["M5 21V4h10v17", "M15 9h4v12", "M9 8h2", "M9 12h2", "M9 16h2", "M3 21h18"],
  check: ["m5 12 4.5 4.5L19 7"],
  dash: ["M6 12h12"],
  help: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M9.5 9.2a2.6 2.6 0 1 1 3.9 2.2c-.9.5-1.4 1.1-1.4 2.1", "M12 17h.01"],
  star: ["m12 3 2.8 5.6 6.2.9-4.5 4.4 1 6.1-5.5-2.9-5.5 2.9 1-6.1L3 9.5l6.2-.9L12 3Z"],
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"],
  spark: ["M12 3v4", "M12 17v4", "M3 12h4", "M17 12h4", "m5.6 5.6 2.8 2.8", "m15.6 15.6 2.8 2.8", "m18.4 5.6-2.8 2.8", "m8.4 15.6-2.8 2.8"],
};

const ALIAS = {
  "circle-check": "circle-check",
  checklist: "list-check",
  "list-check": "list-check",
  "calendar-event": "calendar",
  "chart-line": "trend-up",
  "currency-dollar": "dollar",
  "shopping-cart": "cart",
  "mood-smile": "smile",
  "credit-card": "credit-card",
  "door-exit": "door-exit",
  "truck-return": "truck-return",
  "chart-bar": "chart-bar",
  "shield-check": "shield-check",
  presentation: "presentation",
  adjustments: "adjustments",
  "message-circle": "message",
  scale: "scale",
  refresh: "refresh",
};

export function iconId(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  const bare = s.includes(":") ? s.slice(s.indexOf(":") + 1) : s;
  return bare.replace(/-light$/, "");
}

export function icon(raw, x, y, size = 18, color = "#2563eb", sw = 1.9) {
  const id = iconId(raw);
  const key = ALIAS[id] ?? (P[id] ? id : "spark");
  const paths = (P[key] ?? P.spark)
    .map((d) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`)
    .join("");
  const k = size / 24;
  return `<g transform="translate(${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}) scale(${k.toFixed(4)})">${paths}</g>`;
}

// Иконка в круге/скруглённом квадрате.
export function iconBadge(raw, cx, cy, r, { bg = "#e5ecfd", color = "#2563eb", size = r * 1.1, round = true } = {}) {
  const shape = round
    ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${bg}"/>`
    : `<rect x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" rx="${r * 0.42}" fill="${bg}"/>`;
  return shape + icon(raw, cx - size / 2, cy - size / 2, size, color);
}

// Плитка-иконка как в эталоне: белая рамка-подложка 36×36 со скруглением 10,
// внутри цветной квадрат 28×28 и линейная иконка.
export function iconTile(raw, x, y, size = 36) {
  const k = size / 36;
  const surf = 28 * k;
  const pad = (size - surf) / 2;
  return (
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${10 * k}" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>` +
    `<rect x="${x + pad}" y="${y + pad}" width="${surf}" height="${surf}" rx="${6 * k}" fill="#e5ecfd"/>` +
    icon(raw, x + pad + 3 * k, y + pad + 3 * k, 22 * k, "#2563eb", 2)
  );
}
