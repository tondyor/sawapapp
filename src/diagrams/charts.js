import {
  COL, arr, card, clamp, esc, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Pt, T, R1, fitSize,
} from "./core.js";

const SERIES_COLORS = ["#2563eb", "#64748b", "#0891b2", "#d97706"];

function niceTicks(lo, hi, count = 5) {
  if (lo === hi) {
    hi = lo + 1;
  }
  const span = hi - lo;
  const raw = span / (count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step;
  if (norm <= 1) step = 1;
  else if (norm <= 2) step = 2;
  else if (norm <= 2.5) step = 2.5;
  else if (norm <= 5) step = 5;
  else step = 10;
  step *= mag;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = min; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  return { min, max, ticks };
}

function fmtTick(v) {
  const abs = Math.abs(v);
  if (abs >= 1000) return fmt(v, 0);
  if (Number.isInteger(v)) return String(v);
  return fmt(v, 1);
}

// --- chart-line-points-common-axis ------------------------------------------

export function chartLine(spec) {
  const categories = arr(spec.categories, "categories", 3, 10).map((c, i) =>
    reqStr(c, `categories[${i}]`, 24),
  );
  const series = arr(spec.series, "series", 1, 4).map((s, i) => {
    const o = obj(s, `series[${i}]`);
    const values = arr(o.values, `series[${i}].values`, categories.length, categories.length).map(
      (v, k) => num(v, `series[${i}].values[${k}]`),
    );
    return { name: reqStr(o.name, `series[${i}].name`, 28), values };
  });
  const prefix = str(spec.prefix, "", 3);
  const suffix = str(spec.suffix, "", 12);
  const all = series.flatMap((s) => s.values);
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  if (lo === hi) hi = lo + 1;
  const { min, max, ticks } = niceTicks(lo, hi, 5);
  const W0 = 660;
  const plotX = 46;
  const plotW = 560;
  const plotTop = 30;
  const plotH = 220;
  const plotBottom = plotTop + plotH;
  const yOf = (v) => plotBottom - ((v - min) / (max - min)) * plotH;
  const xOf = (i) => plotX + 52 + ((plotW - 104) * i) / Math.max(1, categories.length - 1);

  let body = Rc(plotX, plotTop, plotW, plotH, { rx: 10, fill: COL.panel });
  // Сетка и подписи Y.
  ticks.forEach((t) => {
    const y = yOf(t);
    if (y >= plotTop - 0.5 && y <= plotBottom + 0.5) {
      body += Ln(plotX, y, plotX + plotW, y, { stroke: t === 0 ? COL.line2 : COL.line, sw: 1, cap: "" });
      body += T(plotX - 10, y + 4, `${prefix}${fmtTick(t)}${suffix && t === ticks[ticks.length - 1] ? "" : ""}`, {
        size: 10.5, fill: COL.mut, anchor: "end",
      });
    }
  });
  // X-подписи.
  categories.forEach((c, i) => {
    body += T(xOf(i), plotBottom + 22, c, { size: 10.5, fill: COL.mut, anchor: "middle" });
  });
  // Серии.
  series.forEach((s, si) => {
    const color = SERIES_COLORS[si % SERIES_COLORS.length];
    const pts = s.values.map((v, i) => ({ x: xOf(i), y: yOf(v), v }));
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${R1(p.x)} ${R1(p.y)}`).join(" ");
    body += Pt(d, { stroke: color, sw: 2.2 });
    pts.forEach((p) => {
      body += Ci(p.x, p.y, 4.2, { fill: color });
    });
  });
  // Легенда.
  const legendSuffix = suffix ? ` (${suffix})` : "";
  let lx = 0;
  body += `<g transform="translate(0 -12)">`;
  series.forEach((s, si) => {
    const color = SERIES_COLORS[si % SERIES_COLORS.length];
    const label = `${s.name}${legendSuffix}`;
    body += Ci(lx + 4, 0, 4, { fill: color });
    body += T(lx + 14, 4, label, { size: 11.5, weight: 600, fill: COL.sub });
    lx += 14 + textW(label, 11.5) + 24;
  });
  body += `</g>`;

  return card(spec, plotBottom + 34, `<g transform="translate(22 0)">${body}</g>`, { W: W0, pad: 22 });
}

// --- chart-lollipop-shared-axis-end-values ----------------------------------

export function chartLollipop(spec) {
  const bars = arr(spec.bars, "bars", 3, 10).map((b, i) => {
    const o = obj(b, `bars[${i}]`);
    return { label: reqStr(o.label, `bars[${i}].label`, 32), value: num(o.value, `bars[${i}].value`) };
  });
  const prefix = str(spec.prefix, "", 3);
  const suffix = str(spec.suffix, "", 12);
  const vals = bars.map((b) => b.value);
  const lo0 = Math.min(0, ...vals);
  const hi0 = Math.max(0, ...vals);
  const { min, max, ticks } = niceTicks(lo0, hi0, 5);

  const bodyW = 640;
  const labelW = Math.min(210, Math.max(120, ...bars.map((b) => textW(b.label, 12) + 24)));
  const axisX0 = labelW + 34;
  const axisX1 = bodyW - 84;
  const plotW = axisX1 - axisX0;
  const xOf = (v) => axisX0 + ((v - min) / (max - min)) * plotW;
  const rowH = 31;
  const topPad = 14;
  const panelH = topPad + bars.length * rowH + 30;
  const zeroX = xOf(0);

  let body = Rc(0, 0, bodyW, panelH, { rx: 12, fill: COL.panel });
  // Вертикальные линии сетки и подписи шкалы.
  ticks.forEach((t) => {
    const x = xOf(t);
    body += Ln(x, 4, x, panelH - 26, {
      stroke: t === 0 ? COL.line2 : COL.line, sw: t === 0 ? 2 : 1, cap: "",
    });
    body += T(x, panelH - 9, `${prefix}${fmtTick(t)}${suffix ? " " + suffix : ""}`, {
      size: 10.5, fill: COL.mut, anchor: "middle",
    });
  });
  bars.forEach((b, i) => {
    const cy = topPad + i * rowH + rowH / 2 - 3;
    const xe = xOf(b.value);
    body += T(14, cy + 4, wrapText(b.label, labelW - 20, 12, 1)[0], {
      size: 12, weight: 500, fill: COL.text,
    });
    body += Ln(zeroX, cy, xe, cy, { stroke: COL.blue, sw: 2.4, cap: "round" });
    body += Ci(xe, cy, 5, { fill: COL.white, stroke: COL.blue, sw: 2 });
    body += Ci(xe, cy, 2.5, { fill: COL.blue });
    const vtext = `${prefix}${fmt(b.value, 2)}${suffix ? " " + suffix : ""}`;
    if (b.value < 0) {
      body += T(xe - 14, cy + 4, vtext, { size: 11.5, weight: 600, fill: COL.ink, anchor: "end" });
    } else {
      body += T(Math.min(xe + 14, bodyW - 4), cy + 4, vtext, {
        size: 11.5, weight: 600, fill: COL.ink, anchor: xe + 14 > bodyW - 70 ? "end" : "start",
      });
    }
  });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- chart-waffle-small-multiples-grid --------------------------------------

export function chartWaffle(spec) {
  const metrics = arr(spec.metrics, "metrics", 3, 4).map((m, i) => {
    const o = obj(m, `metrics[${i}]`);
    return {
      label: reqStr(o.label, `metrics[${i}].label`, 24),
      description: reqStr(o.description, `metrics[${i}].description`, 96),
      count: Math.round(num(o.count, `metrics[${i}].count`, { min: 0, max: 100 })),
    };
  });
  const accents = ["#184099", "#414b5a", "#0891b2", "#5a6d97"];
  const lights = ["#7b9ff3", "#aab3c2", "#6cc3d8", "#9db3e8"];
  const n = metrics.length;
  const panelW = 211;
  const gap = 17;
  const bodyW = n * panelW + (n - 1) * gap;
  const descLines = metrics.map((m) => wrapText(m.description, panelW - 34, 11.5, 4));
  const maxLines = Math.max(...descLines.map((l) => l.length));
  const panelH = 250 + maxLines * 16 + 14;
  let body = "";
  metrics.forEach((m, i) => {
    const x = i * (panelW + gap);
    const accent = accents[i % accents.length];
    const light = lights[i % lights.length];
    body += Rc(x + 0.5, 0.5, panelW - 1, panelH, { rx: 12, fill: COL.white, stroke: COL.line, sw: 1 });
    body += T(x + 16, 40, `${m.count}%`, { size: 30, weight: 800, fill: COL.ink });
    const chip = `${m.count} / 100`;
    const cw = textW(chip, 11) + 20;
    body += Rc(x + panelW - 16 - cw, 21, cw, 18, { rx: 9, fill: "#e5ecfd" });
    body += T(x + panelW - 16 - cw / 2, 33.5, chip, { size: 11, weight: 700, fill: accent, anchor: "middle" });
    // Лоток 10×10.
    const tx = x + 16.5;
    const ty = 58.5;
    body += Rc(tx, ty, 178, 178, { rx: 10, fill: COL.panel, stroke: COL.line, sw: 1 });
    body += Ln(tx + 2, ty + 89, tx + 7, ty + 89, { stroke: COL.line2, sw: 1 });
    body += Ln(tx + 171, ty + 89, tx + 176, ty + 89, { stroke: COL.line2, sw: 1 });
    for (let k = 0; k < 100; k++) {
      const rowFromBottom = Math.floor(k / 10);
      const col = k % 10;
      const cx = tx + 10.5 + col * 16;
      const cy = ty + 154.5 - rowFromBottom * 16;
      if (k < m.count) {
        body += Rc(cx, cy, 13, 13, { rx: 2.5, fill: accent });
        body += Ln(cx + 2, cy + 1, cx + 11, cy + 1, { stroke: light, sw: 1 });
      } else {
        body += Rc(cx, cy, 13, 13, { rx: 2.5, fill: "#e8edf4" });
      }
    }
    const cxMid = x + panelW / 2;
    body += T(cxMid, 268, wrapText(m.label, panelW - 28, 14, 1)[0], {
      size: 14, weight: 700, fill: COL.text, anchor: "middle",
    });
    descLines[i].forEach((line, li) => {
      body += T(cxMid, 290 + li * 16, line, { size: 11.5, fill: COL.mut, anchor: "middle" });
    });
  });
  // Легенда.
  const ly = panelH + 20;
  body += Rc(0, ly - 10, 13, 13, { rx: 3, fill: COL.blue });
  body += Ln(2, ly - 9, 11, ly - 9, { stroke: "#739bf2", sw: 1 });
  body += T(20, ly + 1, "Filled = share", { size: 11, fill: COL.sub });
  body += Rc(128, ly - 10, 13, 13, { rx: 3, fill: "#e8edf4" });
  body += T(148, ly + 1, "Unfilled = remainder", { size: 11, fill: COL.sub });
  body += T(282, ly + 1, "100 cells per panel (1 cell = 1%); filled bottom-to-top, left-to-right", {
    size: 11, fill: COL.mut,
  });
  return card(spec, ly + 20, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- chart-market-sizing-nested-area-circles-callouts -----------------------

export function chartMarketSizing(spec) {
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 32);
  const prefix = str(spec.prefix, "", 3);
  const suffix = str(spec.suffix, "", 12);
  const layers = arr(spec.layers, "layers", 2, 4).map((l, i) => {
    const o = obj(l, `layers[${i}]`);
    return {
      label: reqStr(o.label, `layers[${i}].label`, 24),
      value: num(o.value, `layers[${i}].value`, { min: 0 }),
      description: str(o.description, "", 100),
    };
  });
  const outer = layers[0].value;
  if (!(outer > 0)) throw new Error("Внешний слой должен быть больше нуля");
  for (let i = 1; i < layers.length; i++) {
    if (layers[i].value > layers[i - 1].value) {
      layers[i].value = layers[i - 1].value;
    }
  }
  const bodyW = 632;
  const panelW = 300;
  const panelH = 380;
  const cardX = 334;
  const cardW = bodyW - cardX;
  const cardH = 114;
  const cardGap = 12;
  const cardsH = layers.length * cardH + (layers.length - 1) * cardGap;
  const bottom = 360;
  const cx = panelW / 2;
  const R = 138;
  const fills = ["#dce6fc", "#81a5f3", "#3f74ec", "#184099"];
  const badgeFills = ["#dce6fc", "#81a5f3", "#2563eb", "#184099"];
  const badgeText = ["#184099", "#0f172a", "#ffffff", "#ffffff"];

  let body = T(0, 12, valueLabel.toUpperCase(), { size: 10.5, weight: 700, fill: COL.mut, ls: 0.6 });
  body += Rc(0, 24, panelW, panelH, { rx: 10, fill: COL.panel });
  const circles = layers.map((l, i) => {
    const r = Math.max(8, R * Math.sqrt(l.value / outer));
    const fill = fills[Math.min(i, fills.length - 1)];
    return { ...l, r, cy: bottom - r, fill };
  });
  circles.forEach((c) => {
    body += Ci(cx, c.cy, c.r, { fill: c.fill });
  });
  // Выноски и карточки.
  circles.forEach((c, i) => {
    const cardY = 24 + i * (cardH + cardGap);
    const cyMid = cardY + cardH / 2;
    // Точка-маркер на окружности в направлении карточки.
    const ang = Math.atan2(cyMid - c.cy, cardX - cx);
    const px = cx + Math.cos(ang) * c.r;
    const py = c.cy + Math.sin(ang) * c.r;
    body += Ln(px, py, cardX - 10, py, { stroke: COL.mut, sw: 1 });
    body += Ln(cardX - 10, py, cardX, cyMid, { stroke: COL.mut, sw: 1 });
    body += Ci(px, py, 5.5, { fill: COL.blue });
    body += Ci(px, py, 2.4, { fill: COL.white });

    body += Rc(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
    const badgeBg = badgeFills[Math.min(i, badgeFills.length - 1)];
    const bw = Math.max(48, textW(c.label, 11.5) + 22);
    body += Rc(cardX + 14, cardY + 14, bw, 22, { rx: 11, fill: badgeBg });
    body += T(cardX + 14 + bw / 2, cardY + 29, c.label, {
      size: 11.5, weight: 700, fill: badgeText[Math.min(i, badgeText.length - 1)], anchor: "middle",
    });
    const share = i === 0 ? "100%" : `~${fmt((c.value / outer) * 100, 1)}%`;
    body += T(cardX + cardW - 14, cardY + 30, share, { size: 11.5, fill: COL.mut, anchor: "end" });
    body += T(cardX + 14, cardY + 64, `${prefix}${fmt(c.value, 2)}${suffix}`, {
      size: 22, weight: 800, fill: COL.ink,
    });
    if (c.description) {
      wrapText(c.description, cardW - 28, 11, 2).forEach((line, li) => {
        body += T(cardX + 14, cardY + 86 + li * 15, line, { size: 11, fill: COL.mut });
      });
    }
  });
  const bodyH = 24 + Math.max(panelH, cardsH);
  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- chart-round-person-unit-field ------------------------------------------

const PERSON_PATH =
  "M2.9 3.3A3.1 3.1 0 1 1 9.1 3.3A3.1 3.1 0 1 1 2.9 3.3Z" +
  "M0 9.8Q0 7.2 2.6 7.2L9.4 7.2Q12 7.2 12 9.8L12 16.2A1.1 1.1 0 0 1 9.8 16.2L9.8 10.2L9 10.2L9 26.725A1.275 1.275 0 0 1 6.45 26.725L6.45 17.6Q6 16.8 5.55 17.6L5.55 26.725A1.275 1.275 0 0 1 3 26.725L3 10.2L2.2 10.2L2.2 16.2A1.1 1.1 0 0 1 0 16.2Z";

function personGlyph(x, y, scale, fill) {
  return `<path transform="translate(${R1(x)} ${R1(y)}) scale(${scale})" d="${PERSON_PATH}" fill="${fill}"/>`;
}

export function chartRoundPerson(spec) {
  const totalLabel = reqStr(spec.totalLabel, "totalLabel", 40);
  const unit = str(spec.unit, "people", 16);
  const segments = arr(spec.segments, "segments", 2, 4).map((s, i) => {
    const o = obj(s, `segments[${i}]`);
    return {
      label: reqStr(o.label, `segments[${i}].label`, 24),
      count: Math.round(num(o.count, `segments[${i}].count`, { min: 0, max: 100 })),
      description: str(o.description, "", 80),
    };
  });
  const sum = segments.reduce((a, s) => a + s.count, 0);
  if (sum !== 100) throw new Error("Сумма count должна быть ровно 100");
  const share = segments.slice(0, -1).reduce((a, s) => a + s.count, 0);
  const highlightColors = ["#2563eb", "#87a9f4", "#0891b2"];
  const segColors = segments.map((s, i) =>
    i === segments.length - 1 ? "#cbd5e1" : highlightColors[Math.min(i, highlightColors.length - 1)],
  );

  const bodyW = 876;
  const panelH = 352;
  const cx = 375.5;
  const cy = 175.5;
  const R = 151.5;
  const cell = 30.2;
  const originX = cx - cell * 5;
  const originY = cy - cell * 5;

  const cells = new Array(100).fill(segColors[segColors.length - 1]);
  let cursor = 0;
  segments.forEach((s, i) => {
    const end = Math.min(100, cursor + s.count);
    for (let k = cursor; k < end; k++) cells[k] = segColors[i];
    cursor = end;
  });

  let body = Rc(0, 0, bodyW, panelH, { rx: 12, fill: COL.panel });
  body += Ci(cx, cy, R, { fill: COL.white, stroke: COL.line, sw: 1 });
  // Маска-диск: фигурки внутри круга (отсечение по r <= R − 8).
  body += `<defs><clipPath id="rpf-disc"><circle cx="${cx}" cy="${cy}" r="${R - 2}"/></clipPath></defs>`;
  let figs = "";
  for (let k = 0; k < 100; k++) {
    const rowFromBottom = Math.floor(k / 10);
    const col = k % 10;
    const gx = originX + col * cell + (cell - 12) / 2;
    const gy = originY + (9 - rowFromBottom) * cell + 1;
    figs += personGlyph(gx, gy, 1, cells[k]);
  }
  body += `<g clip-path="url(#rpf-disc)">${figs}</g>`;

  // Левая колонка: доля.
  body += T(24, 160, `${share}%`, { size: 36, weight: 800, fill: COL.ink });
  body += T(24, 186, wrapText(totalLabel, 190, 12.5, 2)[0], { size: 12.5, weight: 700, fill: COL.text });
  body += T(24, 210, `${share} of every 100 ${unit}`, { size: 11.5, fill: COL.mut });

  // Правая колонка: ключ сегментов.
  const keyX = 562;
  const keyW = 292;
  let ky = 46;
  segments.forEach((s, i) => {
    body += Rc(keyX, ky + 4, 13, 13, { rx: 3.5, fill: segColors[i] });
    body += T(keyX + 26, ky + 15, wrapText(s.label, keyW - 90, 12.5, 1)[0], {
      size: 12.5, weight: 700, fill: COL.text,
    });
    body += T(bodyW - 24, ky + 15, `${s.count}%`, { size: 11.5, weight: 700, fill: COL.mut, anchor: "end" });
    if (s.description) {
      wrapText(s.description, keyW - 26, 11, 2).forEach((line, li) => {
        body += T(keyX + 26, ky + 34 + li * 16, line, { size: 11, fill: COL.mut });
      });
    }
    ky += s.description ? 68 : 40;
  });
  const legendY = Math.max(ky + 10, 262);
  body += personGlyph(keyX, legendY - 22, 0.78, "#94a3b8");
  body += T(keyX + 20, legendY, `= 1 of 100 ${unit}`, { size: 11, fill: COL.sub });
  body += T(keyX, legendY + 26, "Filled from the bottom row up, left to right.", { size: 11, fill: COL.mut });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- chart-capacity-glass-load-grid -----------------------------------------

export function chartCapacityGrid(spec) {
  const rows = arr(spec.rows, "rows", 3, 6).map((r, i) => reqStr(r, `rows[${i}]`, 16));
  const columns = arr(spec.columns, "columns", 6, 12).map((c, i) => reqStr(c, `columns[${i}]`, 8));
  const unit = reqStr(spec.unit, "unit", 12);
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 16);
  const capacityLabel = reqStr(spec.capacityLabel, "capacityLabel", 16);
  const excessLabel = reqStr(spec.excessLabel, "excessLabel", 16);
  const totalLabel = reqStr(spec.totalLabel, "totalLabel", 16);
  const raw = arr(spec.cells, "cells", rows.length * columns.length, rows.length * columns.length);
  const map = new Map();
  raw.forEach((c, i) => {
    const o = obj(c, `cells[${i}]`);
    const r = num(o.row, `cells[${i}].row`, { min: 0, max: rows.length - 1 });
    const col = num(o.column, `cells[${i}].column`, { min: 0, max: columns.length - 1 });
    const value = num(o.value, `cells[${i}].value`, { min: 0 });
    const capacity = num(o.capacity, `cells[${i}].capacity`, { min: 0 });
    if (!(capacity > 0)) throw new Error("capacity должен быть больше нуля");
    map.set(`${r}:${col}`, { value, capacity });
  });
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < columns.length; c++) {
      if (!map.has(`${r}:${c}`)) throw new Error("Не хватает ячейки сетки");
    }
  }
  let maxAll = 0;
  for (const cell of map.values()) maxAll = Math.max(maxAll, cell.value, cell.capacity);
  const MAX_BOX = 84;
  const unitPx = MAX_BOX / maxAll;
  const nCols = columns.length;
  const colW = 44;
  const leftW = 132;
  const bodyW = leftW + nCols * colW + 14;
  const rowH = 132;
  const topH = 24;
  const boxW = 24;
  const totalH = 44;
  const legendH = 26;
  const bodyH = topH + rows.length * rowH + totalH + legendH + 8;
  const baselineOf = (r) => topH + r * rowH + 106;

  let body = "";
  // Заголовки колонок.
  columns.forEach((c, i) => {
    const x = leftW + i * colW + colW / 2;
    body += T(x, 12, c, { size: 10, fill: COL.mut, anchor: "middle" });
  });
  // Строки.
  rows.forEach((name, r) => {
    const base = baselineOf(r);
    const rowY = topH + r * rowH;
    let sumV = 0, sumC = 0;
    for (let c = 0; c < nCols; c++) {
      const cell = map.get(`${r}:${c}`);
      sumV += cell.value;
      sumC += cell.capacity;
      const cx = leftW + c * colW + colW / 2;
      const hCap = Math.max(2, cell.capacity * unitPx);
      const hVal = Math.max(cell.value > 0 ? 1.5 : 0, cell.value * unitPx);
      const bx = cx - boxW / 2;
      // Стеклянная колонка-ёмкость.
      body += Rc(bx, base - hCap, boxW, hCap, { rx: 3, fill: "#f8fafc", stroke: "#cbd5e1", sw: 1, opacity: 0.95 });
      body += `<ellipse cx="${R1(cx)}" cy="${R1(base - hCap)}" rx="${boxW / 2}" ry="2.6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>`;
      if (cell.value > 0) {
        if (cell.value <= cell.capacity) {
          body += Rc(cx - (boxW - 8) / 2, base - hVal, boxW - 8, hVal, { rx: 2, fill: COL.blue });
        } else {
          const capH = hCap;
          body += Rc(cx - (boxW - 8) / 2, base - capH, boxW - 8, capH, { rx: 2, fill: COL.blue });
          const overH = Math.min(hVal - capH, 40);
          body += Rc(cx - (boxW - 8) / 2, base - capH - overH, boxW - 8, overH + 2, { rx: 2, fill: COL.amber });
          body += T(cx, base - hVal - 4, `+${fmt(cell.value - cell.capacity, 1)}`, {
            size: 9, weight: 700, fill: COL.amberDark, anchor: "middle",
          });
        }
      }
      body += T(cx, base + 15, fmt(cell.value, 1), { size: 9, fill: COL.mut, anchor: "middle" });
    }
    body += T(0, rowY + 30, wrapText(name, leftW - 12, 12.5, 1)[0], {
      size: 12.5, weight: 700, fill: COL.ink,
    });
    body += T(0, rowY + 46, `${fmt(sumV, 0)} / ${fmt(sumC, 0)} ${unit}`, { size: 10, fill: COL.mut });
  });
  // Итоги по периодам.
  const totalsTop = topH + rows.length * rowH;
  body += Ln(0, totalsTop, bodyW, totalsTop, { stroke: COL.line2, sw: 1, cap: "" });
  body += T(0, totalsTop + 20, totalLabel, { size: 12, weight: 700, fill: COL.ink });
  body += T(0, totalsTop + 35, unit, { size: 10, fill: COL.mut });
  for (let c = 0; c < nCols; c++) {
    let sumV = 0, sumC = 0;
    for (let r = 0; r < rows.length; r++) {
      const cell = map.get(`${r}:${c}`);
      sumV += cell.value;
      sumC += cell.capacity;
    }
    const cx = leftW + c * colW + colW / 2;
    const over = sumV > sumC;
    body += T(cx, totalsTop + 19, fmt(sumV, 0), {
      size: 10.5, weight: 700, fill: over ? COL.amberDark : COL.ink, anchor: "middle",
    });
    body += T(cx, totalsTop + 34, `/ ${fmt(sumC, 0)}`, { size: 9.5, fill: COL.mut, anchor: "middle" });
  }
  // Легенда.
  const ly = totalsTop + totalH + 14;
  let lx = 0;
  body += Rc(lx, ly - 10, 18, 12, { rx: 2, fill: "#f8fafc", stroke: "#cbd5e1", sw: 1 });
  body += T(lx + 24, ly, capacityLabel, { size: 10, fill: COL.sub });
  lx += 24 + textW(capacityLabel, 10) + 20;
  body += Rc(lx, ly - 10, 18, 12, { rx: 2, fill: COL.blue });
  body += T(lx + 24, ly, valueLabel, { size: 10, fill: COL.sub });
  lx += 24 + textW(valueLabel, 10) + 20;
  body += Rc(lx, ly - 10, 18, 12, { rx: 2, fill: COL.amber });
  body += T(lx + 24, ly, excessLabel, { size: 10, fill: COL.sub });

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

void clamp;
void esc;
void fitSize;
