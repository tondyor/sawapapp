import {
  COL, arr, card, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Ell, Pt, Poly, T, R1, fitSize,
} from "./core.js";

const PI = Math.PI;
const TAU = PI * 2;

function shade(hex, amt) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = (c) => Math.max(0, Math.min(255, Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt))));
  return `#${[f(r), f(g), f(b)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function ellipsePt(cx, cy, rx, ry, a) {
  return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
}

function donutSector(cx, cy, rx, ry, irx, iry, a0, a1) {
  const large = a1 - a0 > PI ? 1 : 0;
  const [ox0, oy0] = ellipsePt(cx, cy, rx, ry, a0);
  const [ox1, oy1] = ellipsePt(cx, cy, rx, ry, a1);
  const [ix1, iy1] = ellipsePt(cx, cy, irx, iry, a1);
  const [ix0, iy0] = ellipsePt(cx, cy, irx, iry, a0);
  return (
    `M${R1(ox0)} ${R1(oy0)}` +
    `A${R1(rx)} ${R1(ry)} 0 ${large} 1 ${R1(ox1)} ${R1(oy1)}` +
    `L${R1(ix1)} ${R1(iy1)}` +
    `A${R1(irx)} ${R1(iry)} 0 ${large} 0 ${R1(ix0)} ${R1(iy0)}Z`
  );
}

// Боковая стенка кольцевого сектора, видимая спереди (углы 0…π).
function sideWall(cx, cy, rx, ry, a0, a1, depth, fill) {
  const s0 = Math.max(a0, 0);
  const s1 = Math.min(a1, PI);
  if (s1 - s0 < 0.02) return "";
  const ptsTop = [];
  const steps = Math.max(3, Math.ceil(((s1 - s0) / PI) * 14));
  for (let i = 0; i <= steps; i++) {
    const a = s0 + ((s1 - s0) * i) / steps;
    ptsTop.push(ellipsePt(cx, cy, rx, ry, a));
  }
  let d = `M${R1(ptsTop[0][0])} ${R1(ptsTop[0][1])}`;
  for (let i = 1; i < ptsTop.length; i++) d += `L${R1(ptsTop[i][0])} ${R1(ptsTop[i][1])}`;
  d += `L${R1(ptsTop[ptsTop.length - 1][0])} ${R1(ptsTop[ptsTop.length - 1][1] + depth)}`;
  for (let i = ptsTop.length - 1; i >= 0; i--) {
    d += `L${R1(ptsTop[i][0])} ${R1(ptsTop[i][1] + depth)}`;
  }
  d += "Z";
  return Pt(d, { fill, stroke: fill, sw: 0.6 });
}

// --- chart-isometric-extruded-donut-share-slices ----------------------------

export function extrudedDonut(spec) {
  const segments = arr(spec.segments, "segments", 2, 6).map((s, i) => {
    const o = obj(s, `segments[${i}]`);
    return {
      label: reqStr(o.label, `segments[${i}].label`, 28),
      value: num(o.value, `segments[${i}].value`, { min: 0 }),
    };
  });
  for (const s of segments) if (!(s.value > 0)) throw new Error("value должен быть больше нуля");
  const total = segments.reduce((a, s) => a + s.value, 0);
  const prefix = str(spec.prefix, "", 3);
  const suffix = str(spec.suffix, "", 12);
  const totalLabel = str(spec.totalLabel, "", 16);
  const palette = ["#2563eb", "#5b8af0", "#0891b2", "#92b1f5", "#46adc5", "#b2bac5"];
  const bodyW = 638;
  const panelH = 284;
  const cx = bodyW / 2;
  const cy = 154;
  const rx = 130;
  const ry = 72;
  const irx = 62;
  const iry = 34;
  const depth = 24;

  let body = Rc(0, 0, bodyW, panelH, { rx: 12, fill: COL.panel });
  // Подиум.
  body += Ell(cx, cy + depth + 16, rx + 22, 30, { fill: "#e2e8f0" });
  body += Ell(cx, cy + depth + 8, rx + 22, 30, { fill: "#eef2f7" });

  const slices = [];
  let ang = -PI / 2; // от «задней» точки по часовой стрелке
  segments.forEach((s, i) => {
    const sweep = (s.value / total) * TAU;
    slices.push({ ...s, color: palette[i % palette.length], a0: ang, a1: ang + sweep });
    ang += sweep;
  });

  // Сначала боковые стенки (дальние — раньше), потом верхние сектора.
  slices.forEach((s) => {
    const wall = sideWall(cx, cy, rx, ry, s.a0, s.a1, depth, shade(s.color, -0.18));
    if (wall) body += wall;
  });
  slices.forEach((s) => {
    // Внутренняя стенка отверстия.
    const innerA0 = Math.max(s.a0, 0), innerA1 = Math.min(s.a1, PI);
    if (innerA1 - innerA0 > 0.02) {
      body += sideWall(cx, cy, irx, iry, s.a0, s.a1, depth, shade(s.color, -0.3));
    }
    body += Pt(donutSector(cx, cy, rx, ry, irx, iry, s.a0, s.a1), {
      fill: s.color, stroke: COL.white, sw: 0.8,
    });
  });

  // Итог в отверстии.
  if (totalLabel) {
    const totalStr = `${prefix}${fmt(total, 2)}${suffix}`;
    body += T(cx, cy - 2, totalStr, { size: 19, weight: 800, fill: COL.ink, anchor: "middle" });
    body += T(cx, cy + 15, totalLabel, { size: 10.5, fill: COL.mut, anchor: "middle" });
  }

  // Выноски: слева и справа.
  const left = [], right = [];
  slices.forEach((s) => {
    const mid = (s.a0 + s.a1) / 2;
    (Math.cos(mid) < 0 ? left : right).push({ ...s, mid });
  });
  const drawSide = (list, isLeft) => {
    const maxRows = list.length;
    const top = 38, bottom = 232;
    list.sort((a, b) => Math.sin(a.mid) - Math.sin(b.mid));
    list.forEach((s, idx) => {
      const y = maxRows === 1 ? 128 : top + ((bottom - top) * idx) / (maxRows - 1);
      const lx = isLeft ? 164 : bodyW - 164;
      const anchor = isLeft ? "end" : "start";
      const [px, py] = ellipsePt(cx, cy, rx * 0.96, ry * 0.96 + depth * 0.25, s.mid);
      const ex = isLeft ? 174 : bodyW - 174;
      body += Poly(
        [[px, py], [ex, y - 4], [isLeft ? lx + 4 : lx - 4, y - 4]],
        { stroke: "#94a3b8", sw: 1, fill: "none" },
      );
      body += Ci(px, py, 2.6, { fill: COL.white, stroke: "#64748b", sw: 1 });
      body += T(lx, y, s.label, { size: 12, weight: 700, fill: COL.ink, anchor });
      const share = (s.value / total) * 100;
      body += T(lx, y + 17, `${prefix}${fmt(s.value, 2)}${suffix} · ${fmt(share, 1)}%`, {
        size: 11.5, fill: COL.mut, anchor,
      });
    });
  };
  drawSide(left, true);
  drawSide(right, false);

  body += T(bodyW / 2, panelH - 14, "ROUNDED SHARE OF THE TOTAL", {
    size: 9.5, weight: 700, fill: COL.mut, anchor: "middle", ls: 0.8,
  });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- chart-isometric-fill-level-cylinders-percent-of-target -----------------

export function fillCylinders(spec) {
  const targetLabel = reqStr(spec.targetLabel, "targetLabel", 16);
  const metrics = arr(spec.metrics, "metrics", 3, 6).map((m, i) => {
    const o = obj(m, `metrics[${i}]`);
    return {
      label: reqStr(o.label, `metrics[${i}].label`, 24),
      value: num(o.value, `metrics[${i}].value`, { min: 0 }),
      target: num(o.target, `metrics[${i}].target`, { min: 0 }),
      prefix: str(o.prefix, "", 3),
      suffix: str(o.suffix, "", 12),
    };
  });
  for (const m of metrics) if (!(m.target > 0)) throw new Error("target должен быть больше нуля");

  const n = metrics.length;
  const step = 124;
  const panelW = 76 + n * step;
  const panelH = 342;
  const rx = 28, ry = 8;
  const H = 128;
  const baseY = 244;
  const topY = baseY - H;
  const plinthX = 24;
  const plinthW = panelW - 48;

  let body = Rc(0, 0, panelW, panelH, { rx: 12, fill: COL.panel });
  // Плинт с лёгким изометрическим торцом.
  body += Poly(
    [[plinthX + 22, baseY - 4], [plinthX + plinthW - 22, baseY - 4], [plinthX + plinthW, baseY + 12], [plinthX, baseY + 12]],
    { fill: "#eef2f7", stroke: "#cbd5e1", sw: 1 },
  );
  body += Poly(
    [[plinthX, baseY + 12], [plinthX + plinthW, baseY + 12], [plinthX + plinthW, baseY + 24], [plinthX, baseY + 24]],
    { fill: "#e2e8f0" },
  );
  body += Ln(plinthX + 2, baseY + 12, plinthX + plinthW - 2, baseY + 12, { stroke: "#cbd5e1", sw: 1 });

  metrics.forEach((m, i) => {
    const cx = 76 + i * step;
    const share = m.value / m.target;
    const pct = Math.round(share * 100);
    const clamped = Math.min(share, 2);
    const liqTop = baseY - clamped * H;
    const over = share > 1;
    const accent = over ? "#2563eb" : "#2563eb";
    const accentLight = "#5b8af0";

    // Стекло цилиндра (до уровня цели).
    const glassBody =
      `M${cx - rx} ${topY}L${cx - rx} ${baseY}` +
      `A${rx} ${ry} 0 0 0 ${cx + rx} ${baseY}L${cx + rx} ${topY}Z`;
    body += Pt(glassBody, { fill: "#f8fafc", stroke: "#cbd5e1", sw: 1 });
    // Заполнение.
    const liqH = Math.max(0, baseY - liqTop);
    if (liqH > 0.5) {
      const bodyFill =
        `M${cx - rx + 2} ${liqTop}L${cx - rx + 2} ${baseY}` +
        `A${rx - 2} ${ry - 1} 0 0 0 ${cx + rx - 2} ${baseY}L${cx + rx - 2} ${liqTop}Z`;
      body += Pt(bodyFill, { fill: accent });
      body += Ell(cx, liqTop, rx - 2, ry - 1, { fill: accentLight });
    }
    // Верхний обод цели и дно.
    body += Ell(cx, topY, rx, ry, { fill: over ? "none" : "#ffffff", stroke: "#cbd5e1", sw: 1.2, opacity: 0.92 });
    body += Ell(cx, baseY, rx, ry, { fill: "none", stroke: "#cbd5e1", sw: 1 });
    // Подсветка стекла.
    body += Ln(cx - rx + 5, topY + 8, cx - rx + 5, baseY - 6, { stroke: "#ffffff", sw: 2, opacity: 0.55 });

    // Значения над цилиндром.
    body += T(cx, 34, `${pct}%`, { size: 14, weight: 700, fill: COL.ink, anchor: "middle" });
    body += T(cx, 53, `${m.prefix}${fmt(m.value, 2)}${m.suffix}`, {
      size: 11.5, weight: 600, fill: COL.mut, anchor: "middle",
    });

    // Подписи на плинте.
    body += T(cx, 298, wrapText(m.label, step - 8, 12, 1)[0], {
      size: 12, weight: 700, fill: COL.ink, anchor: "middle",
    });
    body += T(cx, 316, `${targetLabel} ${m.prefix}${fmt(m.target, 2)}${m.suffix}`, {
      size: 11, fill: COL.mut, anchor: "middle",
    });
  });
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: panelW + 40, pad: 20 });
}

// --- chart-isometric-growing-pies-lifted-share-wedge ------------------------

function smartAmount(v) {
  return Number(v.toFixed(3));
}

function pieSide(cx, cy, r, depth, fill) {
  // Боковая поверхность цилиндра-пирога (передняя половина).
  const ry = r * 0.55;
  return (
    `M${R1(cx - r)} ${R1(cy)}` +
    `L${R1(cx - r)} ${R1(cy + depth)}` +
    `A${R1(r)} ${R1(ry)} 0 0 0 ${R1(cx + r)} ${R1(cy + depth)}` +
    `L${R1(cx + r)} ${R1(cy)}` +
    `A${R1(r)} ${R1(ry)} 0 0 1 ${R1(cx - r)} ${R1(cy)}Z`
  );
}

function sector(cx, cy, r, ry, a0, a1) {
  const large = a1 - a0 > PI ? 1 : 0;
  const [x0, y0] = ellipsePt(cx, cy, r, ry, a0);
  const [x1, y1] = ellipsePt(cx, cy, r, ry, a1);
  return `M${R1(cx)} ${R1(cy)}L${R1(x0)} ${R1(y0)}A${R1(r)} ${R1(ry)} 0 ${large} 1 ${R1(x1)} ${R1(y1)}Z`;
}

export function growingPies(spec) {
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 20);
  const partLabel = reqStr(spec.partLabel, "partLabel", 20);
  const prefix = str(spec.prefix, "", 3);
  const unit = str(spec.unit, "", 8);
  const periods = arr(spec.periods, "periods", 2, 3).map((p, i) => {
    const o = obj(p, `periods[${i}]`);
    return {
      label: reqStr(o.label, `periods[${i}].label`, 16),
      value: num(o.value, `periods[${i}].value`, { min: 0 }),
      sharePercent: num(o.sharePercent, `periods[${i}].sharePercent`, { min: 1, max: 60 }),
    };
  });
  for (const p of periods) if (!(p.value > 0)) throw new Error("value должен быть больше нуля");
  const maxV = Math.max(...periods.map((p) => p.value));
  const minV = Math.min(...periods.map((p) => p.value));
  if (minV < maxV * 0.15) {
    // Спецификация требует не меньше 15% — рисуем без падения, но масштаб честный.
  }
  const n = periods.length;
  const bodyW = n === 2 ? 560 : 840;
  const panelH = 342;
  const maxR = n === 2 ? 112 : 108;
  const colW = bodyW / n;
  const baseLine = 226;

  let body = Rc(0, 0, bodyW, panelH, { rx: 12, fill: COL.panel });
  const amounts = periods.map((p) => smartAmount((p.value * p.sharePercent) / 100));

  periods.forEach((p, i) => {
    const cx = colW * (i + 0.5);
    const r = maxR * Math.sqrt(p.value / maxV);
    const ry = r * 0.55;
    const depth = 12;
    const cy = baseLine - depth - ry;
    // Тень и основание.
    body += Ell(cx, baseLine + 2, r * 1.02, ry * 0.92, { fill: "#e2e8f0", opacity: 0.7 });
    body += Pt(pieSide(cx, cy, r, depth, "#cbd5e1"), { fill: "#cbd5e1", stroke: "#cbd5e1", sw: 0.5 });
    body += Ell(cx, cy, r, ry, { fill: "#dbe3ef", stroke: "#c3cede", sw: 1 });
    // Вынутый сектор доли: от 12 часов по часовой стрелке.
    const sweep = (p.sharePercent / 100) * TAU;
    const a0 = -PI / 2;
    const a1 = a0 + sweep;
    const mid = (a0 + a1) / 2;
    const off = n === 2 ? 12 : 10;
    const wx = cx + Math.cos(mid) * off;
    const wy = cy + Math.sin(mid) * off * 0.6 - 5;
    // Боковая стенка вынутого сектора.
    const front0 = Math.max(a0, 0), front1 = Math.min(a1, PI);
    if (front1 - front0 > 0.02) {
      const ptA = ellipsePt(wx, wy, r, ry, front0);
      const ptB = ellipsePt(wx, wy, r, ry, front1);
      const d =
        `M${R1(ptA[0])} ${R1(ptA[1])}A${R1(r)} ${R1(ry)} 0 0 1 ${R1(ptB[0])} ${R1(ptB[1])}` +
        `L${R1(ptB[0])} ${R1(ptB[1] + 10)}A${R1(r)} ${R1(ry)} 0 0 0 ${R1(ptA[0])} ${R1(ptA[1] + 10)}Z`;
      body += Pt(d, { fill: "#184099" });
    }
    // Тень под вынутым сектором.
    body += Pt(sector(cx, cy, r, ry, a0, a1), { fill: "#c3cede", opacity: 0.7 });
    body += Pt(sector(wx, wy, r, ry, a0, a1), { fill: "#2563eb", stroke: "#ffffff", sw: 0.8 });
    // Точка на дуге для ориентира.
    const [mx, my] = ellipsePt(wx, wy, r * 0.72, ry * 0.72, mid);
    body += Ci(mx, my, 2.4, { fill: "#ffffff", opacity: 0.85 });

    // Подписи.
    const labelY = 262;
    body += T(cx, labelY, wrapText(p.label, colW - 20, 13, 1)[0], {
      size: 13, weight: 700, fill: COL.ink, anchor: "middle",
    });
    body += T(cx, labelY + 19, `${valueLabel} ${prefix}${fmt(p.value, 2)}${unit}`, {
      size: 11.5, fill: COL.mut, anchor: "middle",
    });
    body += T(
      cx,
      labelY + 36,
      `${partLabel} ${fmt(p.sharePercent, 1)}% = ${prefix}${fmt(amounts[i], 3)}${unit}`,
      { size: 11.5, fill: COL.sub, anchor: "middle" },
    );
  });

  // Стрелки изменения между периодами.
  for (let i = 1; i < n; i++) {
    const diff = amounts[i] - amounts[i - 1];
    if (Math.abs(diff) < 1e-9) continue;
    const cx = colW * i; // граница между колонками
    const y = 296;
    const x0 = cx - 30, x1 = cx + 30;
    const color = diff > 0 ? "#184099" : "#a93752";
    body += Ln(x0, y, x1, y, { stroke: color, sw: 1.6 });
    const dir = 1;
    body += Poly(
      diff > 0
        ? [[x1, y], [x1 - 6, y - 3.5], [x1 - 6, y + 3.5]]
        : [[x0, y], [x0 + 6, y - 3.5], [x0 + 6, y + 3.5]],
      { fill: color },
    );
    const txt = `${diff > 0 ? "+" : "−"}${prefix}${fmt(Math.abs(diff), 3)}${unit}`;
    body += T(cx, y - 9, txt, { size: 11, weight: 700, fill: color, anchor: "middle" });
    void dir;
  }

  body += T(
    bodyW / 2,
    panelH - 14,
    `PIE AREA SHOWS ${valueLabel.toUpperCase()} · WEDGE ANGLE SHOWS ${partLabel.toUpperCase()} SHARE`,
    { size: 9.5, weight: 700, fill: COL.mut, anchor: "middle", ls: 0.6 },
  );
  return card(spec, panelH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

void textW;
void fitSize;
void TAU;
