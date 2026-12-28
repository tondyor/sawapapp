import {
  COL, arr, card, fmtGroup, num, obj, reqStr, textW, wrapText,
  Rc, Ci, Pt, T, R1,
} from "./core.js";
import { WORLD_LAND, WORLD_BORDERS } from "./world.js";

const PI = Math.PI;

// --- проекция Equal Earth ----------------------------------------------------

const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const SQ3_2 = Math.sqrt(3) / 2;

function eeRaw(lonDeg, latDeg) {
  const lambda = (lonDeg * PI) / 180;
  const phi = (latDeg * PI) / 180;
  const l = Math.asin(SQ3_2 * Math.sin(phi));
  const l2 = l * l;
  const l6 = l2 * l2 * l2;
  const l8 = l6 * l2;
  const x =
    (2 * Math.sqrt(3) * lambda * Math.cos(l)) /
    (3 * (A1 + 3 * A2 * l2 + 7 * A3 * l6 + 9 * A4 * l8));
  const y = l * (A1 + A2 * l2 + A3 * l6 + A4 * l8);
  return [x, y];
}

// Геометрия мира задана в локальных координатах карты 0..820 × 0..399.11.
const SCALE = 151.478;
const EARTH_LOCAL_CX = 410;
const EARTH_LOCAL_CY = 199.553;

function localPoint(lonDeg, latDeg) {
  const [x, y] = eeRaw(lonDeg, latDeg);
  return [EARTH_LOCAL_CX + SCALE * x, EARTH_LOCAL_CY - SCALE * y];
}

// Позиция точки на панели (панель начинается с 0,0; карта сдвинута на 7, 26.06).
const PANEL_SHIFT_X = 7;
const PANEL_SHIFT_Y = 26.06;
const PANEL_CX = EARTH_LOCAL_CX + PANEL_SHIFT_X; // 417
const PANEL_CY = EARTH_LOCAL_CY + PANEL_SHIFT_Y; // 225.613

function project(lonDeg, latDeg) {
  const [x, y] = eeRaw(lonDeg, latDeg);
  return [PANEL_CX + SCALE * x, PANEL_CY - SCALE * y];
}

function f1(n) {
  return String(Math.round(n * 10) / 10);
}

function buildOcean() {
  const pts = [];
  // Верхняя кромка: полюс +90° от -180 до 180.
  for (let lon = -180; lon <= 180; lon += 10) pts.push(localPoint(lon, 90));
  // Правая кромка: lon=180 от +90 до -90.
  for (let lat = 85; lat >= -90; lat -= 5) pts.push(localPoint(180, lat));
  // Нижняя кромка: полюс -90 от 170 до -170.
  for (let lon = 170; lon >= -180; lon -= 10) pts.push(localPoint(lon, -90));
  // Левая кромка: lon=-180 от -85 до +85.
  for (let lat = -85; lat <= 85; lat += 5) pts.push(localPoint(-180, lat));
  // Уберём дубли рядом с полюсами.
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.15) continue;
    out.push(p);
  }
  return out.map(([x, y], i) => `${i === 0 ? "M" : "L"}${f1(x)},${f1(y)}`).join("") + "Z";
}

function buildGraticule() {
  let d = "";
  // Меридианы каждые 10°.
  for (let lon = -180; lon <= 180; lon += 10) {
    for (let lat = -80; lat <= 80; lat += 10) {
      const [x, y] = localPoint(lon, lat);
      d += `${lat === -80 ? "M" : "L"}${f1(x)},${f1(y)}`;
    }
  }
  // Параллели каждые 10° (включая экватор) от -80 до 80.
  for (let lat = -80; lat <= 80; lat += 10) {
    for (let lon = -180; lon <= 180; lon += 10) {
      const [x, y] = localPoint(lon, lat);
      d += `${lon === -180 ? "M" : "L"}${f1(x)},${f1(y)}`;
    }
  }
  return d;
}

const OCEAN_D = buildOcean();
const GRATICULE_D = buildGraticule();

function hashSpec(spec) {
  const s = String(spec ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

// --- map-point-proportional-circles -----------------------------------------

const MAP_X0 = 14;
const MAP_Y0 = 27.06;
const MAP_X1 = 820;
const MAP_Y1 = 382.06;
const MAX_R = 34;

function boxCircleOverlap(box, cx, cy, r) {
  const nx = Math.max(box.x, Math.min(cx, box.x + box.w));
  const ny = Math.max(box.y, Math.min(cy, box.y + box.h));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < (r + 1) * (r + 1);
}

function boxOverlap(a, b, pad = 3) {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

function fmtValue(v) {
  return fmtGroup(v);
}

function circleRadius(value, maxValue) {
  if (!(value > 0) || !(maxValue > 0)) return 0;
  return MAX_R * Math.sqrt(value / maxValue);
}

export function mapCircles(spec) {
  const valueLabel = reqStr(spec.valueLabel, "valueLabel", 28);
  const unit = reqStr(spec.unit, "unit", 16);
  const nodes = arr(spec.nodes, "nodes", 2, 10).map((n, i) => {
    const o = obj(n, `nodes[${i}]`);
    const latitude = num(o.latitude, `nodes[${i}].latitude`, { min: -90, max: 90 });
    const longitude = num(o.longitude, `nodes[${i}].longitude`, { min: -180, max: 180 });
    const value = num(o.value, `nodes[${i}].value`, { min: 0, max: 1000000000 });
    const [x, y] = project(longitude, latitude);
    return {
      label: reqStr(o.label, `nodes[${i}].label`, 24),
      latitude,
      longitude,
      value,
      x,
      y,
    };
  });
  const maxValue = Math.max(...nodes.map((n) => n.value));
  nodes.forEach((n) => {
    n.r = circleRadius(n.value, maxValue);
  });

  const bodyW = 834;
  const bodyH = 502;
  let body = Rc(0, 0, bodyW, bodyH, { rx: 12, fill: COL.panel });

  const uid = "mapclip" + hashSpec(valueLabel + "|" + nodes.map((n) => `${n.label}:${n.latitude}:${n.longitude}:${n.value}`).join(";"));
  body +=
    `<defs><clipPath id="${uid}"><rect x="7" y="1" width="806" height="355" rx="10"/></clipPath></defs>` +
    `<g transform="translate(${PANEL_SHIFT_X} ${PANEL_SHIFT_Y})"><g clip-path="url(#${uid})">` +
    Pt(OCEAN_D, { fill: "#f2f6fe" }) +
    Pt(GRATICULE_D, { stroke: "#dce6fc", sw: 0.6, cap: "" }) +
    Pt(WORLD_LAND, { fill: "#d1d5dc" }) +
    Pt(WORLD_BORDERS, { stroke: COL.panel, sw: 0.6 }) +
    `</g></g>`;

  // Круги мест.
  nodes.forEach((n) => {
    if (n.value > 0) {
      body += Ci(n.x, n.y, n.r, { fill: COL.blue, opacity: 0.28 });
      body += `<circle cx="${R1(n.x)}" cy="${R1(n.y)}" r="${R1(n.r)}" fill="none" stroke="${COL.blue}" stroke-width="1.5"/>`;
      body += Ci(n.x, n.y, 2, { fill: COL.blue });
    } else {
      body += Ci(n.x, n.y, 4.5, { fill: "none", stroke: COL.blue, sw: 1.5 });
      body += Ci(n.x, n.y, 2, { fill: COL.blue });
    }
  });

  // Подписи: две строки в плашке, ищем свободную сторону.
  const placed = [];
  const obstacles = nodes.map((n) => ({ x: n.x, y: n.y, r: Math.max(n.r, 4.5) }));
  nodes.forEach((n) => {
    const line1 = n.label;
    const line2 = `${fmtValue(n.value)} ${unit}`;
    const w1 = textW(line1, 12) * 1.04;
    const w2 = textW(line2, 12);
    const bw = Math.ceil(Math.max(w1, w2)) + 5;
    const bh = 34;
    const gap = 4.5;
    const candidates = [
      { x: n.x + Math.max(n.r, 4.5) + gap, y: n.y - bh / 2 },
      { x: n.x - Math.max(n.r, 4.5) - gap - bw, y: n.y - bh / 2 },
      { x: n.x - bw / 2, y: n.y - Math.max(n.r, 4.5) - gap - bh },
      { x: n.x - bw / 2, y: n.y + Math.max(n.r, 4.5) + gap },
    ];
    const inBounds = (c) =>
      c.x >= MAP_X0 && c.x + bw <= MAP_X1 && c.y >= MAP_Y0 - 20 && c.y + bh <= MAP_Y1 + 8;
    const collides = (c) => {
      const box = { x: c.x, y: c.y, w: bw, h: bh };
      for (const o of obstacles) if (boxCircleOverlap(box, o.x, o.y, o.r)) return true;
      for (const b of placed) if (boxOverlap(box, b)) return true;
      return false;
    };
    let chosen = candidates.find((c) => inBounds(c) && !collides(c));
    if (!chosen) {
      let best = null;
      let bestScore = Infinity;
      for (const c0 of candidates) {
        const c = {
          x: Math.min(MAP_X1 - bw, Math.max(MAP_X0, c0.x)),
          y: Math.min(MAP_Y1 - bh, Math.max(MAP_Y0 - 20, c0.y)),
        };
        const box = { x: c.x, y: c.y, w: bw, h: bh };
        let score = 0;
        for (const o of obstacles) if (boxCircleOverlap(box, o.x, o.y, o.r)) score += 10;
        for (const b of placed) if (boxOverlap(box, b)) score += 5;
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
      chosen = best;
    }
    placed.push({ x: chosen.x, y: chosen.y, w: bw, h: bh });
    body += Rc(chosen.x, chosen.y, bw, bh, { rx: 2, fill: COL.panel });
    body += T(chosen.x + 2, chosen.y + 13.32, line1, { size: 12, weight: 700, fill: COL.text });
    body += T(chosen.x + 2, chosen.y + 29.32, line2, { size: 12, fill: COL.sub });
  });

  // Нижняя легенда: максимум и минимум.
  const legendLabel = valueLabel.toUpperCase();
  body += T(MAP_X0, 406.02, wrapText(legendLabel, bodyW - 28, 11, 1)[0], {
    size: 11, weight: 700, fill: COL.mut,
  });
  const sorted = [...nodes].sort((a, b) => b.value - a.value);
  const legendNodes = [sorted[0]];
  const minNode = sorted[sorted.length - 1];
  if (minNode.value !== sorted[0].value) legendNodes.push(minNode);

  const baseBottom = 486.06;
  let lx = MAP_X0;
  const itemTexts = [];
  legendNodes.forEach((n) => {
    const r = n.value > 0 ? n.r : 4.5;
    const cy = baseBottom - r;
    const text = `${fmtValue(n.value)} ${unit}`;
    if (n.value > 0) {
      body += Ci(lx + r, cy, r, { fill: COL.blue, opacity: 0.28 });
      body += `<circle cx="${R1(lx + r)}" cy="${R1(cy)}" r="${R1(r)}" fill="none" stroke="${COL.blue}" stroke-width="1.5"/>`;
    } else {
      body += Ci(lx + r, cy, r, { fill: "none", stroke: COL.blue, sw: 1.5 });
    }
    body += T(lx + 2 * r + 8, cy + 4.32, text, { size: 12, weight: 700, fill: COL.text });
    const tw = textW(text, 12) * 1.04;
    itemTexts.push({ r, baseline: cy + 4.32 });
    lx += 2 * r + 8 + tw + 20;
  });
  const noteX = lx - 20 + 13;
  const noteY = itemTexts[0].baseline;
  body += T(noteX, noteY, "Circle area is proportional to the value", { size: 12, fill: COL.mut });

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}
