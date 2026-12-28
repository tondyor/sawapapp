import {
  COL, arr, card, clamp, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Ell, Pt, Poly, T, R1, fitSize,
} from "./core.js";
import { iconTile, iconBadge, icon } from "./icons.js";

const PI = Math.PI;
const TAU = PI * 2;

// --- cycle-numbered-ring-side-cards -----------------------------------------

export function numberedRing(spec) {
  const center = str(spec.center, "", 40);
  const stages = arr(spec.stages, "stages", 3, 8).map((s, i) => {
    const o = obj(s, `stages[${i}]`);
    return {
      title: reqStr(o.title, `stages[${i}].title`, 36),
      description: str(o.description, "", 90),
      icon: reqStr(o.icon, `stages[${i}].icon`, 64),
    };
  });
  const n = stages.length;
  const bodyW = 920;
  const ringR = 140;
  const cardW = 270;
  const cardH = 107;
  const gap = 10;

  // Раскладываем карточки по сторонам: cos >= 0 — справа, иначе слева.
  const right = [], left = [];
  stages.forEach((s, i) => {
    const a = -PI / 2 + PI / n + (i * TAU) / n;
    const node = { ...s, i, a, nx: Math.cos(a), ny: Math.sin(a) };
    (node.nx >= -0.0001 ? right : left).push(node);
  });
  const maxSide = Math.max(right.length, left.length);
  const bodyH = Math.max(360, 32 + maxSide * (cardH + gap) - gap + 32);
  const cx = 460;
  const cy = bodyH / 2;

  let body = Rc(0, 0, bodyW, bodyH, { rx: 12, fill: COL.panel });
  // Кольцевые стрелки.
  const gapAngle = Math.max(0.18, Math.min(0.34, 26 / ringR));
  for (let i = 0; i < n; i++) {
    const a0 = -PI / 2 + PI / n + (i * TAU) / n + gapAngle;
    const a1 = -PI / 2 + PI / n + ((i + 1) * TAU) / n - gapAngle;
    const ax0 = cx + ringR * Math.cos(a0), ay0 = cy + ringR * Math.sin(a0);
    const ax1 = cx + ringR * Math.cos(a1), ay1 = cy + ringR * Math.sin(a1);
    const large = a1 - a0 > PI ? 1 : 0;
    body += Pt(
      `M${R1(ax0)} ${R1(ay0)}A${ringR} ${ringR} 0 ${large} 1 ${R1(ax1)} ${R1(ay1)}`,
      { stroke: COL.line2, sw: 1.6, cap: "" },
    );
    // Наконечник по касательной (по часовой стрелке).
    const tx = -Math.sin(a1), ty = Math.cos(a1);
    const px = Math.cos(a1), py = Math.sin(a1);
    const hx = ax1 + tx * 4, hy = ay1 + ty * 4;
    body += Poly(
      [[hx, hy], [ax1 - tx * 4 + px * 5, ay1 - ty * 4 + py * 5], [ax1 - tx * 4 - px * 5, ay1 - ty * 4 - py * 5]],
      { fill: COL.line2 },
    );
  }
  if (center) {
    body += Ci(cx, cy, 44, { fill: COL.white, stroke: COL.line, sw: 1 });
    const lines = wrapText(center, 70, 12, 2);
    lines.forEach((ln, k) => {
      body += T(cx, cy + (lines.length === 1 ? 4 : k * 15 - 2), ln, {
        size: 12, weight: 700, fill: COL.ink, anchor: "middle",
      });
    });
  }

  const placeCard = (node, side, idx, count) => {
    const cardY = 32 + idx * (cardH + gap);
    const x = side === "right" ? 650 : 0;
    const px = cx + ringR * node.nx;
    const py = cy + ringR * node.ny;
    const edgeX = side === "right" ? x : x + cardW;
    const leaderX = side === "right" ? x - 6 : edgeX + 6;
    body += Ln(px + node.nx * 17, py + node.ny * 17, leaderX, cardY + cardH / 2, {
      stroke: COL.line2, sw: 1.5,
    });
    // Узел на кольце.
    body += Ci(px, py, 18.5, { fill: COL.white, stroke: COL.line2, sw: 1 });
    body += Ci(px, py, 16, { fill: COL.blue });
    body += T(px, py + 4.5, String(node.i + 1), {
      size: 13, weight: 700, fill: COL.white, anchor: "middle",
    });
    body += Rc(x + 0.5, cardY + 0.5, cardW - 1, cardH - 1, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
    body += iconTile(node.icon, x + 14, cardY + 14, 36);
    const tx = x + 62;
    body += T(tx, cardY + 30, wrapText(node.title, cardW - 76, 13.5, 1)[0], {
      size: 13.5, weight: 700, fill: COL.ink,
    });
    if (node.description) {
      wrapText(node.description, cardW - 76, 11.5, 3).forEach((ln, k) => {
        body += T(tx, cardY + 52 + k * 16, ln, { size: 11.5, fill: COL.mut });
      });
    }
  };
  right.forEach((node, k) => placeCard(node, "right", k, right.length));
  left.forEach((node, k) => placeCard(node, "left", k, left.length));

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- cycle-head-profile-ring -------------------------------------------------

export function headProfileRing(spec) {
  const center = reqStr(spec.center, "center", 24);
  const stages = arr(spec.stages, "stages", 4, 8).map((s, i) => {
    const o = obj(s, `stages[${i}]`);
    return {
      title: reqStr(o.title, `stages[${i}].title`, 24),
      description: reqStr(o.description, `stages[${i}].description`, 80),
      icon: reqStr(o.icon, `stages[${i}].icon`, 64),
    };
  });
  const n = stages.length;
  const palette = ["#2563eb", "#64748b", "#0891b2", "#5b8af0", "#8894a6", "#46adc5", "#92b1f5", "#b2bac5"];
  const bodyW = 860;
  const bodyH = 408;
  const cx = bodyW / 2;
  const cy = bodyH / 2;
  const rx = 224, ry = 152;
  const irx = 104, iry = 70;

  const pt = (radx, rady, a) => [cx + radx * Math.cos(a), cy + rady * Math.sin(a)];

  let body = Rc(0, 0, bodyW, bodyH, { rx: 12, fill: COL.panel });
  // Подсказка профиля головы: контур лица/черепа позади кольца.
  body += Pt(
    `M${cx - 40} ${cy - ry - 16} C${cx - 210} ${cy - ry - 10} ${cx - rx - 26} ${cy - 90} ${cx - rx - 18} ${cy - 10}` +
      ` C${cx - rx - 8} ${cy + 30} ${cx - rx + 4} ${cy + 58} ${cx - rx + 26} ${cy + 82}` +
      ` C${cx - rx + 46} ${cy + 104} ${cx - rx + 40} ${cy + 124} ${cx - rx + 76} ${cy + 134}` +
      ` C${cx - rx + 112} ${cy + 144} ${cx - 60} ${cy + ry + 34} ${cx + 10} ${cy + ry + 22}` +
      ` C${cx + 120} ${cy + ry + 6} ${cx + rx + 20} ${cy + 80} ${cx + rx + 14} ${cy - 4}` +
      ` C${cx + rx + 6} ${cy - 104} ${cx + 130} ${cy - ry - 18} ${cx - 40} ${cy - ry - 16} Z`,
    { fill: "#ffffff", stroke: "#dbe5f4", sw: 1.5, opacity: 0.7 },
  );
  // Сегменты кольца.
  const segs = [];
  const start = -PI / 2;
  for (let i = 0; i < n; i++) {
    const a0 = start + (i * TAU) / n;
    const a1 = start + ((i + 1) * TAU) / n;
    segs.push({ a0, a1, mid: (a0 + a1) / 2, color: palette[i % palette.length] });
  }
  const sectorPath = (a0, a1) => {
    const large = a1 - a0 > PI ? 1 : 0;
    const [ox0, oy0] = pt(rx, ry, a0);
    const [ox1, oy1] = pt(rx, ry, a1);
    const [ix1, iy1] = pt(irx, iry, a1);
    const [ix0, iy0] = pt(irx, iry, a0);
    return (
      `M${R1(ox0)} ${R1(oy0)}A${rx} ${ry} 0 ${large} 1 ${R1(ox1)} ${R1(oy1)}` +
      `L${R1(ix1)} ${R1(iy1)}A${irx} ${iry} 0 ${large} 0 ${R1(ix0)} ${R1(iy0)}Z`
    );
  };
  segs.forEach((s) => {
    body += Pt(sectorPath(s.a0, s.a1), { fill: s.color, stroke: COL.panel, sw: 3 });
  });

  // Центральный диск.
  body += Ci(cx, cy, 64, { fill: COL.white, stroke: COL.line, sw: 1.2 });
  const clines = wrapText(center, 96, 12, 2);
  clines.forEach((ln, k) => {
    body += T(cx, cy + (clines.length === 1 ? 4 : k * 15 - 2), ln, {
      size: 12, weight: 700, fill: COL.ink, anchor: "middle",
    });
  });

  // Разбиваем подписи на левую и правую половины.
  const left = [], right = [];
  segs.forEach((s, i) => {
    s.stage = stages[i];
    s.index = i;
    (Math.cos(s.mid) < 0 ? left : right).push(s);
  });
  const drawLabels = (list, isLeft) => {
    const top = 46, bottom = bodyH - 46;
    list.sort((a, b) => a.mid - b.mid);
    list.forEach((s, idx) => {
      const y = list.length === 1 ? bodyH / 2 : top + ((bottom - top) * idx) / (list.length - 1);
      const lx = isLeft ? 16 : bodyW - 16;
      const anchor = isLeft ? "start" : "end";
      // Точка на сегменте.
      const [mx, my] = pt((rx + irx) / 2, (ry + iry) / 2, s.mid);
      const elbow = isLeft ? lx + 190 : lx - 190;
      body += Poly(
        [[mx, my], [isLeft ? lx + 176 : lx - 176, y - 4], [isLeft ? lx + 164 : lx - 164, y - 4]],
        { stroke: COL.line2, sw: 1, fill: "none" },
      );
      body += Ci(mx, my, 16, { fill: COL.white, stroke: COL.line, sw: 1 });
      body += icon(s.stage.icon, mx - 9, my - 9, 18, s.color, 1.9);
      // Номер.
      const numX = isLeft ? lx : lx - 18;
      body += T(numX, y - 6, String(s.index + 1).padStart(2, "0"), {
        size: 10, weight: 700, fill: s.color, anchor: isLeft ? "start" : "end",
      });
      body += T(lx, y + 12, wrapText(s.stage.title, 168, 12.5, 1)[0], {
        size: 12.5, weight: 700, fill: COL.ink, anchor,
      });
      wrapText(s.stage.description, 172, 11, 2).forEach((ln, k) => {
        body += T(lx, y + 30 + k * 15, ln, { size: 11, fill: COL.mut, anchor });
      });
      void elbow;
    });
  };
  drawLabels(left, true);
  drawLabels(right, false);

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- journey-footprint-trail -------------------------------------------------

function footprint(x, y, angleDeg, sx, sy, fill) {
  return (
    `<g transform="translate(${R1(x)} ${R1(y)}) rotate(${R1(angleDeg)}) scale(${sx} ${sy})">` +
  Pt(
      "M0 31C5 31 8.6 27 8.6 21.5C8.6 13 11.5 4 13 -5C14.4 -13.5 10.6 -20.5 2 -20.8C-6.4 -21 -13.4 -16.8 -13.4 -9.6C-13.4 -3 -5 1 -4 8.5C-3.4 13.5 -8.6 16 -8.6 21.5C-8.6 27 -5 31 0 31Z",
      { fill },
    ) +
    Ell(-9.5, -29.6, 5, 6.4, { fill }).replace("/>", ` transform="rotate(-8 -9.5 -29.6)"/>`) +
    Ell(-0.3, -29.4, 3.4, 4, { fill }) +
    Ell(6.7, -27.4, 3.1, 3.6, { fill }).replace("/>", ` transform="rotate(10 6.7 -27.4)"/>`) +
    Ell(12.4, -22.6, 2.7, 3.1, { fill }).replace("/>", ` transform="rotate(20 12.4 -22.6)"/>`) +
    Ell(16, -17.4, 2.3, 2.6, { fill }).replace("/>", ` transform="rotate(30 16 -17.4)"/>`) +
    `</g>`
  );
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function footprintTrail(spec) {
  const steps = arr(spec.steps, "steps", 4, 6).map((s, i) => {
    const o = obj(s, `steps[${i}]`);
    return {
      title: reqStr(o.title, `steps[${i}].title`, 24),
      description: reqStr(o.description, `steps[${i}].description`, 80),
    };
  });
  const n = steps.length;
  const bodyW = 748;
  const bodyH = 602;
  const shades = ["#acc4f7", "#91b0f5", "#769df2", "#5b8af0", "#4076ed", "#2563eb"];

  // Опорные точки тропы из шести шагов (panel-local координаты).
  const anchors = [
    { f1: [92.29, 443.52, 75.73], f2: [117.65, 468.52, 89.73], badge: [98.7, 407.1], label: [90.5, 321.9], side: "above" },
    { f1: [213.36, 410.35, 54.66], f2: [246.02, 424.55, 68.66], badge: [253.1, 460.8], label: [286.2, 501.8], side: "below" },
    { f1: [313.39, 334.5, 36.05], f2: [348.87, 337.54, 50.05], badge: [295.1, 302.4], label: [314.6, 226.4], side: "above" },
    { f1: [401.13, 234.46, 36.05], f2: [436.61, 237.5, 50.05], badge: [454.9, 269.6], label: [443.8, 304.6], side: "below" },
    { f1: [503.98, 147.45, 54.66], f2: [536.64, 161.65, 68.66], badge: [496.9, 111.2], label: [463.8, 29.3], side: "above" },
    { f1: [632.35, 103.48, 75.73], f2: [657.71, 128.48, 89.73], badge: [651.3, 164.8], label: [659.5, 209.2], side: "below" },
  ];
  const picks = [];
  for (let i = 0; i < n; i++) picks.push(Math.round((i * (anchors.length - 1)) / (n - 1)));
  const shadeStart = shades.length - n;

  let body = Rc(0, 0, bodyW, bodyH, { rx: 12, fill: COL.panel });

  steps.forEach((s, i) => {
    const a = anchors[picks[i]];
    const color = shades[shadeStart + i];
    const [x1, y1, r1] = a.f1;
    const [x2, y2, r2] = a.f2;
    // Пара следов: левый развёрнут зеркально.
    body += footprint(x1, y1, r1, -0.95, 0.95, color);
    body += footprint(x2, y2, r2, 0.95, 0.95, color);

    const [bx, by] = a.badge;
    const [lx, ly] = a.label;
    const above = a.side === "above";
    // Коннектор между бейджем и подписью.
    const cy1 = above ? by - 10 : by + 10;
    const cy2 = above ? ly + 16 : ly - 26;
    body += Ln(bx, cy1, bx + (lx - bx) * 0.25, cy2, { stroke: COL.line2, sw: 1.5 });
    // Бейдж с номером шага.
    body += Rc(bx - 10, by - 10, 20, 20, { rx: 10, fill: COL.white, stroke: COL.line2, sw: 1 });
    body += Rc(bx - 8, by - 8, 16, 16, { rx: 8, fill: COL.blue });
    body += T(bx, by + 3.6, String(i + 1), { size: 10, weight: 700, fill: COL.white, anchor: "middle" });

    // Подпись: заголовок и описание по центру.
    body += T(lx, ly, wrapText(s.title, 150, 14, 1)[0], {
      size: 14, weight: 700, fill: COL.text, anchor: "middle",
    });
    const lines = wrapText(s.description, 142, 12, 3);
    lines.forEach((ln, k) => {
      body += T(lx, ly + 19.8 + k * 16, ln, { size: 12, fill: COL.mut, anchor: "middle" });
    });
  });

  body += T(14.9, 583.5, "Schematic: equal strides show order, not duration", {
    size: 12, fill: COL.mut,
  });
  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- journey-trail-elevation-profile-flagged-camps ---------------------------

export function elevationProfile(spec) {
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 28);
  const start = num(spec.start, "start", { min: 0 });
  const unit = reqStr(spec.unit, "unit", 8);
  const stages = arr(spec.stages, "stages", 4, 7).map((s, i) => {
    const o = obj(s, `stages[${i}]`);
    return {
      name: reqStr(o.name, `stages[${i}].name`, 18),
      duration: num(o.duration, `stages[${i}].duration`, { min: 0 }),
      label: reqStr(o.label, `stages[${i}].label`, 24),
      value: num(o.value, `stages[${i}].value`, { min: 0 }),
    };
  });
  for (const s of stages) if (!(s.duration > 0)) throw new Error("duration должен быть больше нуля");
  const position = str(spec.position, "", 18);
  const prefix = str(spec.prefix, "", 3);
  const suffix = str(spec.suffix, "", 12);

  const bodyW = 820;
  const plotX = 44;
  const plotTop = 96;
  const plotBottom = 320;
  const plotW = bodyW - plotX - 96;
  const plotH = plotBottom - plotTop;
  const totalDur = stages.reduce((a, s) => a + s.duration, 0);
  const values = [start, ...stages.map((s) => s.value)];
  const maxV = Math.max(1, ...values);
  const mag = Math.pow(10, Math.floor(Math.log10(maxV)));
  let axisMax = Math.ceil(maxV / (mag / 2)) * (mag / 2);
  if (axisMax <= 0) axisMax = 1;
  const ticks = [];
  const step = axisMax / 4;
  for (let t = 0; t <= axisMax + 1e-9; t += step) ticks.push(Number(t.toFixed(6)));
  const yOf = (v) => plotBottom - (v / axisMax) * plotH;

  // X-границы стадий.
  const xs = [plotX];
  stages.forEach((s) => xs.push(xs[xs.length - 1] + (s.duration / totalDur) * plotW));
  const points = values.map((v, i) => ({ x: xs[i], y: yOf(v), v }));

  let body = T(0, 12, valueLabel, { size: 11.5, weight: 600, fill: COL.sub });
  body += Rc(0, 20, bodyW, 392, { rx: 12, fill: COL.panel });
  // Полосы фона по тикам.
  for (let i = 0; i < ticks.length - 1; i++) {
    const yTop = yOf(ticks[i + 1]);
    const h = yOf(ticks[i]) - yTop;
    body += Rc(plotX, yTop, plotW, h, { fill: i % 2 === 0 ? "#f8fafc" : "#eef3fe" });
  }
  // Подсветка текущей стадии.
  const posIdx = stages.findIndex((s) => s.name === position);
  if (posIdx >= 0) {
    body += Rc(xs[posIdx], plotTop, xs[posIdx + 1] - xs[posIdx], plotH, {
      fill: "#dce6fc", opacity: 0.55,
    });
  }
  // Горизонтальные линии и подписи оси Y.
  ticks.forEach((t) => {
    const y = yOf(t);
    body += Ln(plotX, y, plotX + plotW, y, { stroke: "#dbe5f4", sw: 1, cap: "" });
    body += T(plotX - 10, y + 4, `${prefix}${fmt(t, 1)}${suffix}`, {
      size: 10, fill: COL.mut, anchor: "end",
    });
  });
  // Кривая местности.
  let area = `M${R1(points[0].x)} ${plotBottom}L${R1(points[0].x)} ${R1(points[0].y)}`;
  let line = `M${R1(points[0].x)} ${R1(points[0].y)}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const mx = (a.x + b.x) / 2;
    const seg = `C${R1(mx)} ${R1(a.y)} ${R1(mx)} ${R1(b.y)} ${R1(b.x)} ${R1(b.y)}`;
    line += seg;
    area += seg;
  }
  area += `L${R1(points[points.length - 1].x)} ${plotBottom}Z`;
  body += Pt(area, { fill: "#bfd2f6", opacity: 0.55 });
  body += Ln(plotX, plotBottom, plotX + plotW, plotBottom, { stroke: COL.line2, sw: 1, cap: "" });
  body += Pt(line, { stroke: COL.blueDark, sw: 2.4 });

  // Флажки лагерей на границах стадий.
  const maxIdx = values.indexOf(Math.max(...values));
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const stage = stages[i - 1];
    const isSummit = i === maxIdx;
    const flagH = 34;
    const flagColor = isSummit ? COL.amber : COL.blue;
    body += Ci(p.x, p.y, 4.2, { fill: COL.white, stroke: COL.blueDark, sw: 2 });
    body += Ln(p.x, p.y, p.x, p.y - flagH, { stroke: flagColor, sw: 1.8 });
    body += Poly(
      [[p.x, p.y - flagH], [p.x + 17, p.y - flagH + 5], [p.x, p.y - flagH + 10]],
      { fill: flagColor },
    );
    const label = isSummit ? `${stage.label} · peak` : stage.label;
    const lw = Math.max(textW(stage.label, 11), textW(`${prefix}${fmt(stage.value, 2)}${suffix}`, 11)) + 12;
    let textX = clamp(p.x, plotX + lw / 2 + 4, plotX + plotW - lw / 2 - 4);
    const anchor = "middle";
    const labelY = Math.max(plotTop + 18, p.y - flagH - 28);
    body += T(textX, labelY, wrapText(stage.label, 160, 11, 2)[0], {
      size: 11, weight: 700, fill: COL.ink, anchor, // опора на лагерь
    });
    body += T(textX, labelY + 15, `${prefix}${fmt(stage.value, 2)}${suffix}`, {
      size: 11, weight: 600, fill: isSummit ? COL.amberDark : COL.blueDark, anchor,
    });
  }
  // Стартовое значение.
  body += T(plotX + 8, Math.min(plotBottom - 6, points[0].y + 16), `${prefix}${fmt(start, 2)}${suffix}`, {
    size: 10.5, fill: COL.mut,
  });

  // Ось X: стадии и длительности.
  const axisY = plotBottom + 12;
  body += Ln(plotX, axisY, plotX + plotW, axisY, { stroke: COL.line2, sw: 1, cap: "" });
  stages.forEach((s, i) => {
    const x0 = xs[i], x1 = xs[i + 1];
    const mid = (x0 + x1) / 2;
    body += Ln(x0, axisY, x0, axisY + 5, { stroke: COL.line2, sw: 1 });
    body += T(clamp(mid, plotX + 24, plotX + plotW - 24), axisY + 20, wrapText(s.name, Math.max(44, x1 - x0 - 4), 11, 1)[0], {
      size: 11, weight: 700, fill: COL.ink, anchor: "middle",
    });
    body += T(clamp(mid, plotX + 24, plotX + plotW - 24), axisY + 35, `${fmt(s.duration, 2)} ${unit}`, {
      size: 10, fill: COL.mut, anchor: "middle",
    });
  });
  body += Ln(xs[stages.length], axisY, xs[stages.length], axisY + 5, { stroke: COL.line2, sw: 1 });

  // Плашка «You are here».
  if (posIdx >= 0) {
    const mid = (xs[posIdx] + xs[posIdx + 1]) / 2;
    const pw = 78;
    const px = clamp(mid - pw / 2, plotX + 2, plotX + plotW - pw - 2);
    const py = plotBottom - 26;
    body += Rc(px, py, pw, 20, { rx: 10, fill: COL.white, stroke: COL.blue, sw: 1 });
    body += Ci(px + 12, py + 10, 3, { fill: COL.blue });
    body += T(px + 20, py + 13.5, "You are here", { size: 10, weight: 700, fill: COL.blue });
  } else if (position) {
    // Если позиция не совпала по имени — показываем значок без привязки.
    body += T(plotX, 34, position, { size: 10.5, fill: COL.mut });
  }
  return card(spec, 412, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

void iconBadge;
void fitSize;
