import {
  COL, arr, card, fitSize, fmtGroup, num, obj, reqStr, textW,
  Rc, Ln, Pt, T, R1,
} from "./core.js";

const PI = Math.PI;
const TAU = PI * 2;

const GROUP_COLORS = ["#2563eb", "#64748b", "#0891b2", "#7c83d9", "#b45309"];

function mixWhite(hex, t) {
  const s = hex.replace("#", "");
  const ch = (i) => parseInt(s.slice(i, i + 2), 16);
  const mix = (i) => Math.round(ch(i) + (255 - ch(i)) * t);
  return `#${[0, 2, 4].map((i) => mix(i).toString(16).padStart(2, "0")).join("")}`;
}

function money(v) {
  const n = Math.round((Number(v) + Number.EPSILON) * 100) / 100;
  return fmtGroup(n);
}

function sectorPath(cx, cy, r0, r1, a0, a1) {
  const sweep = a1 - a0;
  if (!(sweep > 1e-6)) return "";
  if (sweep >= TAU - 1e-5) {
    return (
      sectorPath(cx, cy, r0, r1, a0, a0 + PI) +
      sectorPath(cx, cy, r0, r1, a0 + PI, a1)
    );
  }
  const large = sweep > PI ? 1 : 0;
  const p = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(r1, a0);
  const [x1, y1] = p(r1, a1);
  const [x2, y2] = p(r0, a1);
  const [x3, y3] = p(r0, a0);
  return (
    `M${R1(x0)} ${R1(y0)} A${r1} ${r1} 0 ${large} 1 ${R1(x1)} ${R1(y1)} ` +
    `L${R1(x2)} ${R1(y2)} A${r0} ${r0} 0 ${large} 0 ${R1(x3)} ${R1(y3)} Z`
  );
}

function fullRing(cx, cy, r0, r1, fill) {
  return Pt(sectorPath(cx, cy, r0, r1, -PI / 2, -PI / 2 + TAU), { fill });
}

// --- manufacturing-costed-bom ------------------------------------------------

export function costedBom(spec) {
  const unit = reqStr(spec.unit, "unit", 9);

  const groups = arr(spec.groups, "groups", 1, 5).map((g, i) => {
    const o = obj(g, `groups[${i}]`);
    const q = num(o.quantity, `groups[${i}].quantity`, { min: 1, max: 1000 });
    if (!Number.isInteger(q)) throw new Error("Количество группы должно быть целым числом");
    return { label: reqStr(o.label, `groups[${i}].label`, 22), quantity: q };
  });
  const groupLabels = groups.map((g) => g.label);
  if (new Set(groupLabels).size !== groupLabels.length) {
    throw new Error("Названия групп должны быть уникальными");
  }

  const components = arr(spec.components, "components", 1, 10).map((c, i) => {
    const o = obj(c, `components[${i}]`);
    return {
      label: reqStr(o.label, `components[${i}].label`, 22),
      price: num(o.price, `components[${i}].price`, { min: 0, max: 1000000 }),
      letter: String.fromCharCode(65 + i),
    };
  });
  const compLabels = components.map((c) => c.label);
  if (new Set(compLabels).size !== compLabels.length) {
    throw new Error("Названия компонентов должны быть уникальными");
  }

  const allocsRaw = arr(spec.allocations, "allocations", 1, 24).map((a, i) => {
    const o = obj(a, `allocations[${i}]`);
    const q = num(o.quantity, `allocations[${i}].quantity`, { min: 1, max: 1000 });
    if (!Number.isInteger(q)) throw new Error("Количество в аллокации должно быть целым числом");
    const from = reqStr(o.from, `allocations[${i}].from`, 22);
    const to = reqStr(o.to, `allocations[${i}].to`, 22);
    const gi = groupLabels.indexOf(from);
    if (gi < 0) throw new Error(`Неизвестная группа в allocations: ${from}`);
    const ci = compLabels.indexOf(to);
    if (ci < 0) throw new Error(`Неизвестный компонент в allocations: ${to}`);
    return { gi, ci, quantity: q };
  });

  const seenPairs = new Set();
  allocsRaw.forEach((a) => {
    const key = `${a.gi}:${a.ci}`;
    if (seenPairs.has(key)) {
      throw new Error("Пара «группа — компонент» указана дважды");
    }
    seenPairs.add(key);
  });
  groups.forEach((g, gi) => {
    if (!allocsRaw.some((a) => a.gi === gi)) {
      throw new Error(`Для группы ${g.label} нет ни одной аллокации`);
    }
  });
  components.forEach((c, ci) => {
    if (!allocsRaw.some((a) => a.ci === ci)) {
      throw new Error(`Компонент ${c.label} нигде не используется`);
    }
  });

  // Расчёты стоимости.
  const groupCosts = groups.map(() => 0);
  const compQty = components.map(() => 0);
  const groupAllocs = groups.map(() => []);
  allocsRaw.forEach((a) => {
    const pieces = groups[a.gi].quantity * a.quantity;
    const cost = pieces * components[a.ci].price;
    groupCosts[a.gi] += cost;
    compQty[a.ci] += pieces;
    groupAllocs[a.gi].push({ ...a, pieces, cost });
  });
  const compCosts = components.map((c, i) => compQty[i] * c.price);
  const total = groupCosts.reduce((a, v) => a + v, 0);

  // --- левая часть: вложенное кольцо стоимости ---
  const cx = 116;
  const cy = 116;
  const innerR0 = 46;
  const innerR1 = 71;
  const outerR0 = 73;
  const outerR1 = 108;
  let body = "";

  const labelAngles = [];
  if (total > 0) {
    let a = -PI / 2;
    groups.forEach((g, gi) => {
      const sweep = (groupCosts[gi] / total) * TAU;
      if (sweep > 0) {
        body += Pt(sectorPath(cx, cy, innerR0, innerR1, a, a + sweep), {
          fill: GROUP_COLORS[gi % GROUP_COLORS.length],
        });
      }
      a += sweep;
    });
    a = -PI / 2;
    groups.forEach((g, gi) => {
      const base = GROUP_COLORS[gi % GROUP_COLORS.length];
      const list = groupAllocs[gi];
      list.forEach((al, k) => {
        const sweep = (al.cost / total) * TAU;
        const fill = mixWhite(base, Math.min(0.84, 0.34 + 0.15 * k));
        if (sweep > 0) {
          body += Pt(sectorPath(cx, cy, outerR0, outerR1, a, a + sweep), { fill });
        }
        if (sweep >= 0.22) {
          labelAngles.push({ mid: a + sweep / 2, letter: components[al.ci].letter });
        }
        a += sweep;
      });
    });
  } else {
    body += fullRing(cx, cy, innerR0, innerR1, "#e2e8f0");
    body += fullRing(cx, cy, outerR0, outerR1, "#e2e8f0");
  }

  labelAngles.forEach(({ mid, letter }) => {
    const lx = cx + 90.5 * Math.cos(mid);
    const ly = cy + 90.5 * Math.sin(mid) + 4.3;
    body += T(lx, ly, letter, {
      size: 12, weight: 700, fill: COL.text, anchor: "middle",
    });
  });

  body += T(cx, cy - 2.96, money(total), {
    size: 14, weight: 700, fill: COL.sub, anchor: "middle",
  });
  body += T(cx, cy + 13.82, unit, {
    size: 12, fill: COL.sub, anchor: "middle",
  });
  body += T(cx, 246.32, "Angles show cost shares · zero costs", {
    size: 12, fill: COL.mut, anchor: "middle",
  });
  body += T(cx, 262.32, "appear in the list", {
    size: 12, fill: COL.mut, anchor: "middle",
  });

  // --- правая часть: закупки и сборки ---
  const tableLeft = 255;
  const tableRight = 453.84;
  const qtyX = 370.67;

  let right = "";
  right += T(tableLeft, 14.32, "Purchase list", { size: 12, weight: 700, fill: COL.sub });
  right += T(qtyX, 14.32, "Qty", { size: 12, fill: COL.sub });
  right += T(tableRight, 14.32, unit, { size: 12, fill: COL.sub, anchor: "end" });

  let sepY = 0;
  components.forEach((c, i) => {
    const top = 22 + i * 24;
    // Бейдж с буквой.
    right += Rc(tableLeft, top, 20, 20, { rx: 10, fill: COL.white, stroke: COL.line2, sw: 1 });
    right += Rc(tableLeft + 2, top + 2, 16, 16, { rx: 8, fill: "#eceef1" });
    right += T(tableLeft + 10, top + 13.6, c.letter, {
      size: 10, weight: 700, fill: "#414b5a", anchor: "middle",
    });
    // Название.
    const maxLabelW = qtyX - 8 - (tableLeft + 26);
    right += T(tableLeft + 26, top + 14.32, c.label, {
      size: fitSize(c.label, maxLabelW, 12, 9), weight: 700, fill: COL.sub,
    });
    right += T(qtyX, top + 14.32, String(compQty[i]), { size: 12, fill: COL.sub });
    right += T(tableRight, top + 14.32, money(compCosts[i]), {
      size: 12, weight: 700, fill: COL.sub, anchor: "end",
    });
    sepY = top + 22;
    right += Ln(tableLeft, sepY, tableRight, sepY, { stroke: COL.line2, sw: 0.7, cap: "" });
  });

  const assyHeaderY = sepY + 24.32;
  right += T(tableLeft, assyHeaderY, "Assemblies · pieces per assembly", {
    size: 12, weight: 700, fill: COL.sub,
  });

  const firstSwatchY = assyHeaderY + 18.68;
  let lastBase2 = firstSwatchY;
  groups.forEach((g, gi) => {
    const swatchY = firstSwatchY + gi * 41;
    const base1 = swatchY + 4.32;
    const base2 = base1 + 16;
    lastBase2 = base2;
    const color = GROUP_COLORS[gi % GROUP_COLORS.length];
    right += Ln(257, swatchY, 268, swatchY, { stroke: color, sw: 4, cap: "butt" });
    right += T(275, base1, g.label, { size: 12, weight: 700, fill: COL.sub });
    const qtyStr = `×${g.quantity}`;
    const nameW = textW(g.label, 12);
    const qx = Math.min(tableRight - 60, 275 + nameW + 6);
    right += T(qx, base1, qtyStr, { size: 12, fill: COL.sub });
    right += T(tableRight, base1, money(groupCosts[gi]), {
      size: 12, weight: 700, fill: COL.sub, anchor: "end",
    });
    const summary = groupAllocs[gi]
      .map((al) => `${components[al.ci].letter} ×${al.quantity}`)
      .join(" · ");
    const maxSumW = tableRight - 275;
    right += T(275, base2, summary, {
      size: fitSize(summary, maxSumW, 12, 8), fill: COL.mut,
    });
  });

  const rightBottom = lastBase2 + 15.68;
  const bodyH = Math.max(rightBottom, 271);

  body += Ln(241, 1, 241, rightBottom, { stroke: COL.line2, sw: 0.8, cap: "" });
  body += right;

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, {
    W: 502, pad: 20,
  });
}
