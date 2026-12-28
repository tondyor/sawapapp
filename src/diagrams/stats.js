import {
  COL, arr, card, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Pt, T, R1, fitSize,
} from "./core.js";
import { iconTile } from "./icons.js";

const GREEN = { fg: "#137a5f", bg: "#e2f7f0" };
const RED = { fg: "#a93752", bg: "#fee8ec" };
const NEUTRAL = { fg: "#475569", bg: "#eef2f7" };

function deltaColor(diff, better) {
  if (!better || diff === 0) return NEUTRAL;
  const good = better === "lower" ? diff < 0 : diff > 0;
  return good ? GREEN : RED;
}

function minMax(values) {
  let lo = values[0], hi = values[0];
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return { lo, hi };
}

function safeStroke(v) {
  return String(v ?? "—")
    .replace(/−/g, "-")
    .replace(/\s+(K|M|B|pts|%|hrs|orders|tickets)$/i, "$1");
}

function signed(diff, prefix, suffix, decimals) {
  const s = fmt(Math.abs(diff), decimals);
  const sign = diff > 0 ? "+" : diff < 0 ? "-" : "";
  return `${sign}${prefix}${s}${suffix}`;
}

function withUnit(v, prefix, suffix, decimals = 2) {
  return `${prefix}${fmt(v, decimals)}${suffix}`;
}

function decimalsOf(value) {
  const s = String(value);
  if (!s.includes(".")) return 0;
  return Math.min(2, s.split(".")[1].length);
}

function metricDecimals(values) {
  return values.reduce((m, v) => Math.max(m, decimalsOf(v)), 0);
}

function formatValue(v, prefix, suffix, decimals) {
  return `${prefix}${fmt(v, decimals)}${suffix}`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    if (m * mag >= v) return m * mag;
  }
  return 10 * mag;
}

// --- stats-divided-grid-side-icon-values ------------------------------------

export function statsDividedGrid(spec) {
  const stats = arr(spec.stats, "stats", 2, 6).map((s, i) => {
    const o = obj(s, `stats[${i}]`);
    return {
      icon: reqStr(o.icon, `stats[${i}].icon`, 64),
      value: reqStr(o.value, `stats[${i}].value`, 12),
      label: reqStr(o.label, `stats[${i}].label`, 36),
    };
  });
  const n = stats.length;
  const cols = n === 4 ? 2 : n === 2 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const cw = 214;
  const ch = 89.5;
  const panelW = cols * cw - 1 + 28; // совпадает с эталоном: 3 колонки → 670
  const innerW = panelW - 28;
  const innerH = rows * ch;
  const panelH = innerH + 28;
  const totalW = panelW + 40;
  let body = Rc(0, 0, panelW, panelH, { rx: 10, fill: COL.panel });
  body += Rc(14, 14, innerW, innerH, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
  for (let c = 1; c < cols; c++) {
    body += Ln(14 + c * cw, 26, 14 + c * cw, 14 + innerH - 12, { stroke: COL.line2, sw: 1 });
  }
  if (rows > 1) {
    body += Ln(26, 14 + ch, 14 + innerW - 12, 14 + ch, { stroke: COL.line2, sw: 1 });
  }
  stats.forEach((s, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = 14 + col * cw + 14;
    const y = 14 + row * ch;
    body += iconTile(s.icon, x, y + 13);
    const tx = x + 48;
    const maxW = cw - 58;
    const vs = fitSize(s.value, maxW, 27, 15);
    body += T(tx, y + 45, s.value, { size: vs, weight: 800, fill: COL.ink });
    const label = wrapText(s.label, maxW, 12.5, 1)[0];
    body += T(tx, y + 72, label, { size: 12.5, fill: "#475569" });
  });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: totalW });
}

// --- общий разбор метрик для спарклайнов ------------------------------------

function parseSeriesMetrics(spec, { allowTarget = false, zeroBased = false } = {}) {
  const categories = arr(spec.categories, "categories", 4, 12).map((c, i) =>
    reqStr(c, `categories[${i}]`, 6),
  );
  const metrics = arr(spec.metrics, "metrics", 3, 8).map((m, i) => {
    const o = obj(m, `metrics[${i}]`);
    const values = arr(o.values, `metrics[${i}].values`, categories.length, categories.length).map(
      (v, k) =>
        num(v, `metrics[${i}].values[${k}]`, zeroBased ? { min: 0 } : {}),
    );
    const better = o.better === "higher" || o.better === "lower" ? o.better : "";
    const hasTarget = allowTarget && o.target != null && o.target !== "" && Number.isFinite(Number(o.target));
    return {
      label: reqStr(o.label, `metrics[${i}].label`, 28),
      description: str(o.description, "", 40),
      values,
      prefix: str(o.prefix, "", 3),
      suffix: str(o.suffix, "", 12),
      better,
      target: hasTarget ? Number(o.target) : null,
      icon: str(o.icon, "", 64),
    };
  });
  return { categories, metrics };
}

// --- stats-trend-cards-sparkline-current-value ------------------------------

export function statsTrendCards(spec) {
  const { categories, metrics } = parseSeriesMetrics(spec, { zeroBased: true });
  const n = metrics.length;
  const cols = n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const cardW = 243;
  const cardH = 209;
  const gapX = 13;
  const gapY = 13;
  const panelW = 14 + cols * cardW + (cols - 1) * gapX + 14;
  const gridH = rows * cardH + (rows - 1) * gapY;
  const noteH = 27;
  const panelH = 14 + gridH + noteH;
  const totalW = panelW + 40;
  const anyIcon = metrics.some((m) => m.icon);
  let body = Rc(0, 0, panelW, panelH, { rx: 10, fill: COL.panel });

  metrics.forEach((m, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = 14 + col * (cardW + gapX);
    const y = 14 + row * (cardH + gapY);
    const dec = metricDecimals(m.values);
    const last = m.values[m.values.length - 1];
    const prev = m.values[m.values.length - 2];
    const diff = last - prev;
    const tone = deltaColor(diff, m.better);
    body += Rc(x, y, cardW, cardH, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
    let labelX = x + 14;
    if (anyIcon) {
      body += iconTile(m.icon || "tabler:spark", x + 14, y + 14, 36);
      labelX = x + 62;
    }
    body += T(labelX, y + 37, wrapText(m.label, x + cardW - 14 - labelX, 12.5, 1)[0], {
      size: 12.5, weight: 700, fill: COL.text,
    });
    const headText = formatValue(last, m.prefix, m.suffix, Math.max(dec, 1));
    body += T(x + 14, y + 94, fitSize(headText, cardW - 28, 26, 16), {
      size: 26, weight: 800, fill: COL.ink,
    });

    const pillText = signed(diff, m.prefix, m.suffix, Math.max(dec, 1));
    const pw = Math.max(44, textW(pillText, 11.5) + 18);
    const pillY = y + 62;
    body += Rc(x + cardW - 14 - pw, pillY, pw, 22, { rx: 11, fill: tone.bg });
    body += T(x + cardW - 14 - pw / 2, pillY + 15, pillText, {
      size: 11.5, weight: 700, fill: tone.fg, anchor: "middle",
    });
    body += T(x + cardW - 14, y + 98, `vs ${categories[categories.length - 2]}`, {
      size: 11, fill: COL.mut, anchor: "end",
    });

    // Спарклайн: шкала от нуля до собственного максимума.
    const px = x + 14;
    const py = y + 122;
    const pwPlot = cardW - 61;
    const phPlot = 52;
    const top = niceMax(Math.max(...m.values));
    const bottom = y + 174;
    const sy = (v) => bottom - (v / top) * phPlot;
    const step = (pwPlot - 12) / Math.max(1, m.values.length - 1);
    const pts = m.values.map((v, k) => ({ x: px + 6 + k * step, y: sy(v) }));
    const d = pts.map((p, k) => `${k === 0 ? "M" : "L"}${R1(p.x)} ${R1(p.y)}`).join(" ");
    body += Ln(px, bottom, px + pwPlot, bottom, { stroke: COL.line2, sw: 1, cap: "" });
    body += Ln(px, py, px + pwPlot, py, { stroke: COL.line2, sw: 1, dash: "2 3", cap: "" });
    body += Pt(`${d} L${R1(px + pwPlot)} ${R1(bottom)} L${px} ${R1(bottom)} Z`, { fill: "#e5ecfd" });
    body += Pt(d, { stroke: COL.blue, sw: 2 });
    const end = pts[pts.length - 1];
    body += Ci(end.x, end.y, 5, { fill: COL.white, stroke: COL.blue, sw: 2 });
    body += Ci(end.x, end.y, 2.5, { fill: COL.blue });
    const peakStr = formatValue(Math.max(...m.values), m.prefix, m.suffix, Math.max(dec, 1));
    body += T(px + pwPlot + 10, py + 4, peakStr, { size: 10, fill: COL.mut });
    body += T(px + pwPlot + 10, bottom + 4, formatValue(0, m.prefix, m.suffix, 0), {
      size: 10, fill: COL.mut,
    });
    body += T(x + 14, y + 194, categories[0], { size: 10.5, fill: COL.mut });
    body += T(x + cardW - 14, y + 194, categories[categories.length - 1], {
      size: 10.5, fill: COL.mut, anchor: "end",
    });
  });

  const note =
    "Each sparkline has its own scale, from 0 to its peak · Change: final period minus the one before";
  body += T(14, panelH - 10, wrapText(note, panelW - 28, 10, 1)[0], { size: 10, fill: COL.mut });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: totalW });
}

// --- stats-sparkline-table-row-scaled-trends-derived-change -----------------

export function statsSparklineTable(spec) {
  const { categories, metrics } = parseSeriesMetrics(spec, { allowTarget: true });
  const itemLabel = reqStr(spec.itemLabel, "itemLabel", 18);
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 18);
  const changeLabel = reqStr(spec.changeLabel, "changeLabel", 18);
  const anyTarget = metrics.some((m) => m.target != null);
  const targetLabel = anyTarget ? str(spec.targetLabel, "Target", 18) : "";
  const anyIcon = metrics.some((m) => m.icon);

  const totalW = 794;
  const panelW = 754;
  const headH = 44;
  const rowH = 74;
  const rowsH = metrics.length * rowH;
  const panelH = headH + rowsH + 13;
  const innerW = panelW - 2;
  const xItem = 14;
  const xText = 62;
  const xSpark = 288;
  const sparkW = 128;
  const xMinMax = 424;
  const xVal = 536;
  const xChg = anyTarget ? 596 : 600;
  const xTgt = 700;

  const th = { size: 10, weight: 700, fill: COL.mut, ls: 0.5 };
  let body = Rc(0, 0, panelW, panelH, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
  body += Ln(14, headH, panelW - 14, headH, { stroke: COL.line2, sw: 1, cap: "" });
  body += T(xItem, 25, itemLabel.toUpperCase(), th);
  body += T(xSpark, 25, `${categories[0]} – ${categories[categories.length - 1]}`.toUpperCase(), th);
  body += T(xVal, 25, valueLabel.toUpperCase(), th);
  body += T(xChg, 25, changeLabel.toUpperCase(), th);
  if (anyTarget) body += T(xTgt, 25, targetLabel.toUpperCase(), th);

  metrics.forEach((m, i) => {
    const y = headH + i * rowH;
    if (i > 0) body += Ln(14, y, panelW - 14, y, { stroke: COL.line, sw: 1, cap: "" });
    const dec = metricDecimals(m.values);
    const last = m.values[m.values.length - 1];
    const prev = m.values[m.values.length - 2];
    const diff = last - prev;
    const tone = deltaColor(diff, m.better);

    let tx = xText;
    if (anyIcon) {
      body += iconTile(m.icon || "tabler:spark", xItem, y + 19, 36);
    }
    body += T(tx, y + 30, wrapText(m.label, xSpark - tx - 16, 12.5, 1)[0], {
      size: 12.5, weight: 700, fill: COL.text,
    });
    if (m.description) {
      body += T(tx, y + 54, wrapText(m.description, xSpark - tx - 16, 10.5, 1)[0], {
        size: 10.5, fill: COL.mut,
      });
    }

    // Спарклайн со своей шкалой min…max.
    const { lo, hi } = minMax(m.values);
    const range = hi - lo || Math.max(1, Math.abs(hi) * 0.2);
    const pyTop = y + 22;
    const pyBottom = pyTop + 30;
    const padX = 6;
    const step = (sparkW - padX * 2) / Math.max(1, m.values.length - 1);
    const pts = m.values.map((v, k) => ({
      x: xSpark + padX + k * step,
      y: pyBottom - ((v - lo) / range) * 30,
    }));
    const d = pts.map((p, k) => `${k === 0 ? "M" : "L"}${R1(p.x)} ${R1(p.y)}`).join(" ");
    body += Ln(xSpark, pyTop, xSpark + sparkW, pyTop, { stroke: COL.line2, sw: 1, dash: "2 3", cap: "" });
    body += Ln(xSpark, pyBottom, xSpark + sparkW, pyBottom, { stroke: COL.line2, sw: 1, dash: "2 3", cap: "" });
    body += Pt(d, { stroke: COL.blue, sw: 2 });
    let iMax = 0, iMin = 0;
    m.values.forEach((v, k) => {
      if (v > m.values[iMax]) iMax = k;
      if (v < m.values[iMin]) iMin = k;
    });
    const first = pts[0];
    const lastPt = pts[pts.length - 1];
    body += Ci(first.x, first.y, 4.5, { fill: COL.white, stroke: COL.blue, sw: 2 });
    body += Ci(lastPt.x, lastPt.y, 5.5, { fill: COL.blue });
    body += Ci(lastPt.x, lastPt.y, 2.2, { fill: COL.white });
    body += T(xMinMax, y + 26, safeStroke(formatValue(hi, m.prefix, m.suffix, dec)), {
      size: 10, fill: COL.mut,
    });
    body += T(xMinMax, y + 56, safeStroke(formatValue(lo, m.prefix, m.suffix, dec)), {
      size: 10, fill: COL.mut,
    });

    body += T(xVal, y + 42, formatValue(last, m.prefix, m.suffix, Math.max(dec, 0)), {
      size: 13, weight: 700, fill: COL.ink,
    });
    body += T(xChg, y + 42, signed(diff, m.prefix, m.suffix, Math.max(dec, 0)), {
      size: 12, weight: 700, fill: tone.fg,
    });
    if (anyTarget && m.target != null) {
      let meet = null;
      if (m.better) meet = m.better === "higher" ? last >= m.target : last <= m.target;
      const tcol = meet == null ? COL.text : meet ? GREEN.fg : RED.fg;
      body += T(xTgt, y + 42, formatValue(m.target, m.prefix, m.suffix, metricDecimals([m.target])), {
        size: 12, weight: 700, fill: tcol,
      });
    }
  });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: totalW });
}

// Убираем неиспользуемый импорт, чтобы линтеры не ругались.
void Ci;
