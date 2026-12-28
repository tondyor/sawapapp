import {
  COL, arr, card, clamp, esc, fitSize, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Pt, Poly, T, R1,
} from "./core.js";
import { icon } from "./icons.js";

const PI = Math.PI;
const TAU = PI * 2;

function hexMix(a, b, t) {
  const pa = a.replace("#", "");
  const pb = b.replace("#", "");
  const ch = (s, i) => parseInt(s.slice(i, i + 2), 16);
  const f = (i) => {
    const v = Math.round(ch(pa, i) + (ch(pb, i) - ch(pa, i)) * t);
    return v.toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(2)}${f(4)}`;
}

function initialsOf(name) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const first = words[0][0] ?? "";
  const second = words.length > 1 ? words[words.length - 1][0] ?? "" : "";
  return (first + second).toUpperCase();
}

function crestCard({ x, y, w, h, crestH, bulge, fill, hiFill, hiOpacity, curveStroke, curveOpacity, rx }) {
  const cx = x + w / 2;
  const d = `M${R1(x)} ${R1(y)} H${R1(x + w)} V${R1(y + crestH)} Q${R1(cx)} ${R1(y + crestH + bulge)} ${R1(x)} ${R1(y + crestH)} Z`;
  const hi = `M${R1(x)} ${R1(y)} H${R1(x + w * 0.68)} Q${R1(x + w * 0.34)} ${R1(y + crestH * 0.66)} ${R1(x)} ${R1(y + crestH - 8)} Z`;
  const curve = `M${R1(x)} ${R1(y + crestH)} Q${R1(cx)} ${R1(y + crestH + bulge)} ${R1(x + w)} ${R1(y + crestH)}`;
  return (
    Rc(x, y, w, h, { rx, fill: COL.white, stroke: COL.line, sw: 1 }) +
    Pt(d, { fill }) +
    Pt(hi, { fill: hiFill, opacity: hiOpacity }) +
    Pt(curve, { stroke: curveStroke, sw: 1, opacity: curveOpacity })
  );
}

// --- chart-hierarchical-donut-breakdown -------------------------------------

function donutSector(cx, cy, r0, r1, a0, a1) {
  const large = a1 - a0 > PI ? 1 : 0;
  const p = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(r1, a0);
  const [x1, y1] = p(r1, a1);
  const [x2, y2] = p(r0, a1);
  const [x3, y3] = p(r0, a0);
  return (
    `M${R1(x0)} ${R1(y0)} A${r1} ${r1} 0 ${large} 1 ${R1(x1)} ${R1(y1)}` +
    ` L${R1(x2)} ${R1(y2)} A${r0} ${r0} 0 ${large} 0 ${R1(x3)} ${R1(y3)} Z`
  );
}

const HIER_GROUPS = [
  { base: "#2563eb", dark: "#1e4fc4", light: "#92b1f5" },
  { base: "#64748b", dark: "#526074", light: "#b2bac5" },
  { base: "#0891b2", dark: "#077a96", light: "#84c8d9" },
  { base: "#92b1f5", dark: "#7a9ae0", light: "#c9d8fa" },
  { base: "#7c83d9", dark: "#666dc4", light: "#c2c6f0" },
];

function segColor(pal, k, idx) {
  if (k <= 1) return pal.base;
  if (k === 2) return idx === 0 ? pal.base : pal.light;
  if (idx === 0) return pal.dark;
  if (idx === k - 1) return pal.light;
  const span = k - 1;
  const t = Math.min(1, Math.max(0.18, idx / span + 0.15));
  return hexMix(pal.base, pal.light, t);
}

export function hierarchicalDonut(spec) {
  const totalLabel = reqStr(spec.totalLabel, "totalLabel", 20);
  const unit = str(spec.unit, "", 16);
  const groups = arr(spec.groups, "groups", 3, 5).map((g, i) => {
    const o = obj(g, `groups[${i}]`);
    return {
      name: reqStr(o.name, `groups[${i}].name`, 20),
      description: reqStr(o.description, `groups[${i}].description`, 66),
    };
  });
  const names = groups.map((g) => g.name);
  if (new Set(names).size !== names.length) throw new Error("Названия групп должны быть уникальными");
  const segments = arr(spec.segments, "segments", 6, 20).map((s, i) => {
    const o = obj(s, `segments[${i}]`);
    const group = reqStr(o.group, `segments[${i}].group`, 20);
    const label = reqStr(o.label, `segments[${i}].label`, 18);
    const value = num(o.value, `segments[${i}].value`, { min: 0 });
    if (!(value > 0)) throw new Error("Значение сегмента должно быть больше нуля");
    if (!names.includes(group)) throw new Error(`Неизвестная группа: ${group}`);
    return { group, label, value };
  });
  groups.forEach((g) => {
    if (!segments.some((s) => s.group === g.name)) {
      throw new Error(`В группе ${g.name} нет сегментов`);
    }
  });

  const n = groups.length;
  const bodyW = 880;
  const cardW = n === 3 ? 240 : n === 4 ? 199 : 156;
  const step = cardW + 16;
  const margin = (bodyW - (n - 1) * step) / 2;

  const groupTotals = groups.map((g) =>
    segments.filter((s) => s.group === g.name).reduce((a, s) => a + s.value, 0),
  );
  const grand = groupTotals.reduce((a, v) => a + v, 0);

  const masterCy = 76;
  const masterR = 73;
  const masterR0 = 50;
  const railY = masterCy + masterR + 16;
  const childCy = railY + 18 + 16 + 54;
  const childR = 54;
  const childR0 = 38;
  const cardTop = childCy + childR + 16;
  const maxRows = Math.max(...groups.map((g) => segments.filter((s) => s.group === g.name).length));
  const cardH = 72.5 + maxRows * 20 + 20;
  const bodyH = cardTop + cardH + 2;

  let body = "";
  const cxOf = (i) => margin + i * step;

  // Коннекторы сверху вниз от мастер-доната к дочерним.
  body += Ln(bodyW / 2, masterCy + masterR + 4, bodyW / 2, railY, { stroke: COL.line2, sw: 1, cap: "" });
  body += Ln(cxOf(0), railY, cxOf(n - 1), railY, { stroke: COL.line2, sw: 1, cap: "" });
  for (let i = 0; i < n; i++) {
    const x = cxOf(i);
    body += Ln(x, railY, x, childCy - childR - 6, { stroke: COL.line2, sw: 1, cap: "" });
    body += Ci(x, childCy - childR - 10, 5, { fill: COL.white, stroke: HIER_GROUPS[i % 5].base, sw: 2 });
    body += Ci(x, childCy - childR - 10, 2.5, { fill: HIER_GROUPS[i % 5].base });
  }

  // Мастер-донат.
  const masterCx = bodyW / 2;
  let ang = -PI / 2;
  groups.forEach((g, i) => {
    const sweep = (groupTotals[i] / grand) * TAU;
    body += Pt(donutSector(masterCx, masterCy, masterR0, masterR, ang, ang + sweep), {
      fill: HIER_GROUPS[i % 5].base,
    });
    ang += sweep;
  });
  body += T(masterCx, masterCy - 8, fmt(grand, 2), { size: 18, weight: 800, fill: COL.ink, anchor: "middle" });
  const holeLabel = `${totalLabel}${unit ? ` (${unit})` : ""}`;
  const holeLines = wrapText(holeLabel, 88, 9, 2);
  holeLines.forEach((ln, k) => {
    body += T(masterCx, masterCy + 9 + k * 12, ln, { size: 9, fill: COL.mut, anchor: "middle" });
  });

  // Дочерние донаты и карточки-реестры.
  groups.forEach((g, i) => {
    const cx = cxOf(i);
    const left = cx - cardW / 2;
    const pal = HIER_GROUPS[i % 5];
    const segs = segments.filter((s) => s.group === g.name);
    const gTotal = groupTotals[i];
    const pct = (gTotal / grand) * 100;
    let a = -PI / 2;
    segs.forEach((s, k) => {
      const sweep = (s.value / gTotal) * TAU;
      body += Pt(donutSector(cx, childCy, childR0, childR, a, a + sweep), {
        fill: segColor(pal, segs.length, k),
      });
      a += sweep;
    });
    body += T(cx, childCy - 8, `${fmt(pct, 1)}%`, { size: 12.5, weight: 700, fill: COL.ink, anchor: "middle" });
    const valStr = `${fmt(gTotal, 2)}${unit ? ` ${unit}` : ""}`;
    body += T(cx, childCy + 8, valStr, {
      size: fitSize(valStr, 68, 9.5, 7), fill: COL.mut, anchor: "middle",
    });

    // Карточка.
    body += Rc(left, cardTop, cardW, cardH, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
    body += T(left + 12, cardTop + 27, wrapText(g.name, cardW - 20, 13, 1)[0], {
      size: fitSize(g.name, cardW - 20, 13, 10), weight: 700, fill: COL.ink,
    });
    wrapText(g.description, cardW - 24, 10.5, 2).forEach((ln, k) => {
      body += T(left + 12, cardTop + 46 + k * 15, ln, { size: 10.5, fill: COL.mut });
    });
    const divY = cardTop + 72.5;
    body += Ln(left + 12, divY, left + cardW - 12, divY, { stroke: COL.line, sw: 1, cap: "" });
    segs.forEach((s, k) => {
      const ry = divY + 24 + k * 20;
      body += Ci(left + 15.5, ry - 3.5, 4, { fill: segColor(pal, segs.length, k) });
      body += T(left + 26.5, ry, wrapText(s.label, cardW - 90, 11, 1)[0], {
        size: fitSize(s.label, cardW - 90, 11, 8.5), fill: COL.sub,
      });
      body += T(left + cardW - 11.5, ry, fmt(s.value, 2), {
        size: 11, weight: 700, fill: COL.ink, anchor: "end",
      });
    });
  });

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: 920, pad: 20, bodyTop: 76 });
}

// --- org-chart-department-portraits -----------------------------------------

function orgConnector(parentX, parentBottom, railY, childX, childTop, r = 8) {
  let out = "";
  const tipY = childTop;
  const lineEnd = tipY - 7;
  const dir = childX >= parentX ? 1 : -1;
  if (Math.abs(childX - parentX) > 0.5) {
    const d =
      `M${R1(parentX)} ${R1(railY)} L${R1(childX - dir * r)} ${R1(railY)} ` +
      `Q${R1(childX)} ${R1(railY)} ${R1(childX)} ${R1(railY + r)} L${R1(childX)} ${R1(lineEnd)}`;
    out += Pt(d, { stroke: COL.line2, sw: 1.5 });
  } else {
    out += Ln(parentX, railY, childX, lineEnd, { stroke: COL.line2, sw: 1.5, cap: "" });
  }
  out += Poly(
    [[childX - 4.5, tipY - 7], [childX, tipY], [childX + 4.5, tipY - 7]],
    { fill: COL.line2 },
  );
  return out;
}

function portraitCard(node, cx, top, w, h, { level }) {
  const left = cx - w / 2;
  const leader = level === "leader";
  const dept = level === "dept";
  const crestH = leader ? 41 : dept ? 37 : 29;
  const bulge = leader ? 15 : dept ? 15 : 15;
  const avatarY = top + (leader ? 46 : dept ? 42 : 34);
  const avatarR = leader || dept ? 29 : 23;
  const badgeR = leader || dept ? 24 : 18;
  const nameY = top + (leader ? 99 : dept ? 95 : 80.7);
  const roleY = top + (leader ? 118.3 : dept ? 114.3 : 99.3);

  let out = "";
  // Тень.
  out += Rc(left + 8, top + 3, w, h, { rx: 12, fill: COL.ink, opacity: 0.06 });
  if (leader) {
    out += crestCard({
      x: left, y: top, w, h, crestH, bulge,
      fill: "#2459cb", hiFill: "#5981d7", hiOpacity: 0.32,
      curveStroke: "#ffffff", curveOpacity: 0.3, rx: 12,
    });
  } else if (dept) {
    out += crestCard({
      x: left, y: top, w, h, crestH, bulge,
      fill: COL.blue, hiFill: "#5988f0", hiOpacity: 0.32,
      curveStroke: "#ffffff", curveOpacity: 0.3, rx: 12,
    });
  } else {
    out += crestCard({
      x: left, y: top, w, h, crestH, bulge,
      fill: "#e5ecfd", hiFill: "#d3e0fb", hiOpacity: 0.55,
      curveStroke: "#8dacee", curveOpacity: 0.8, rx: 12,
    });
  }
  // Аватар.
  out += Ci(cx, avatarY, avatarR, {
    fill: COL.white, stroke: leader || dept ? "#87a9f4" : "#7a9fed", sw: 1.5,
  });
  out += Ci(cx, avatarY, badgeR, { fill: leader ? COL.blue : "#e5ecfd" });
  if (node.name) {
    out += T(cx, avatarY + (leader || dept ? 5.6 : 3.9), initialsOf(node.name), {
      size: leader || dept ? 15.5 : 11, weight: 700,
      fill: leader ? COL.white : COL.blueDark, anchor: "middle",
    });
  } else {
    const isz = leader || dept ? 24 : 18;
    out += icon(node.icon, cx - isz / 2, avatarY - isz / 2, isz, leader ? COL.white : COL.blueDark, 2);
  }
  // Имя и роль.
  if (node.name) {
    const maxW = w - 18;
    const nameSize = fitSize(node.name, maxW, leader ? 14 : dept ? 12.5 : 11.5, 8.5);
    out += T(cx, nameY, node.name, {
      size: nameSize, weight: 700, fill: COL.ink, anchor: "middle",
    });
  }
  const roleLines = wrapText(node.role, w - 16, leader || dept ? 10 : 9.5, 2);
  roleLines.forEach((ln, k) => {
    out += T(cx, roleY + k * (leader || dept ? 14.5 : 14), ln, {
      size: leader || dept ? 10 : 9.5, fill: COL.mut, anchor: "middle",
    });
  });
  return out;
}

export function orgPortraits(spec) {
  const leader = obj(spec.leader, "leader");
  const leaderNode = {
    name: str(leader.name, "", 28),
    role: reqStr(leader.role, "leader.role", 36),
    icon: str(leader.icon, "", 64),
  };
  if (!leaderNode.name && !leaderNode.icon) throw new Error("У руководителя должны быть имя или иконка");
  const departments = arr(spec.departments, "departments", 2, 3).map((d, i) => {
    const o = obj(d, `departments[${i}]`);
    const ld = obj(o.leader, `departments[${i}].leader`);
    const node = {
      name: str(ld.name, "", 28),
      role: reqStr(ld.role, `departments[${i}].leader.role`, 36),
      icon: str(ld.icon, "", 64),
    };
    if (!node.name && !node.icon) throw new Error("У руководителя отдела должны быть имя или иконка");
    return { name: reqStr(o.name, `departments[${i}].name`, 24), leader: node };
  });
  const deptNames = departments.map((d) => d.name);
  if (new Set(deptNames).size !== deptNames.length) throw new Error("Названия отделов должны быть уникальными");
  const members = arr(spec.members, "members", 2, 9).map((m, i) => {
    const o = obj(m, `members[${i}]`);
    const dept = reqStr(o.department, `members[${i}].department`, 24);
    if (!deptNames.includes(dept)) throw new Error(`Неизвестный отдел: ${dept}`);
    const node = {
      department: dept,
      name: str(o.name, "", 28),
      role: reqStr(o.role, `members[${i}].role`, 36),
      icon: str(o.icon, "", 64),
    };
    if (!node.name && !node.icon) throw new Error("У сотрудника должны быть имя или иконка");
    return node;
  });

  const nDepts = departments.length;
  const byDept = departments.map((d) => members.filter((m) => m.department === d.name));
  const maxM = Math.max(1, ...byDept.map((l) => l.length));
  const deptPitch = Math.min(330, (1000 - (nDepts - 1) * 20) / nDepts);
  const memberW = clamp(Math.floor((deptPitch - 22 - (maxM - 1) * 10) / maxM), 96, 140);
  const memberPitch = memberW + 10;
  const bodyW = Math.max(870, nDepts * deptPitch + (nDepts - 1) * 20);

  const center = bodyW / 2;
  const deptCx = departments.map((_, i) => center + (i - (nDepts - 1) / 2) * deptPitch);

  const leaderTop = 0;
  const leaderH = 136;
  const leaderW = 236;
  const deptTop = 184;
  const deptW = 206;
  const deptH = 132;
  const railY = leaderH + 18;
  const deptBottom = deptTop + deptH;
  const rail2Y = deptBottom + 18;
  const memberTop = rail2Y + 20;
  const memberH = 131;
  const memberBottom = memberTop + memberH;
  const bracketY = memberBottom + 16;
  const bodyH = bracketY + 16;

  let body = "";
  // Коннекторы: руководитель → отделы.
  body += Ln(center, leaderTop + leaderH, center, railY, { stroke: COL.line2, sw: 1.5, cap: "" });
  deptCx.forEach((x) => {
    body += orgConnector(center, leaderTop + leaderH, railY, x, deptTop);
  });
  // Коннекторы: отдел → сотрудники.
  departments.forEach((d, i) => {
    const list = byDept[i];
    if (!list.length) return;
    const dcx = deptCx[i];
    body += Ln(dcx, deptBottom, dcx, rail2Y, { stroke: COL.line2, sw: 1.5, cap: "" });
    const mcxs = list.map((_, j) => dcx + (j - (list.length - 1) / 2) * memberPitch);
    mcxs.forEach((mx) => {
      body += orgConnector(dcx, deptBottom, rail2Y, mx, memberTop);
    });
  });

  // Карточки руководителя и отделов.
  body += portraitCard(leaderNode, center, leaderTop, leaderW, leaderH, { level: "leader" });
  departments.forEach((d, i) => {
    body += portraitCard(d.leader, deptCx[i], deptTop, deptW, deptH, { level: "dept" });
  });

  // Сотрудники и скобки отделов.
  departments.forEach((d, i) => {
    const list = byDept[i];
    const dcx = deptCx[i];
    if (!list.length) return;
    const mcxs = list.map((_, j) => dcx + (j - (list.length - 1) / 2) * memberPitch);
    list.forEach((m, j) => {
      body += portraitCard(m, mcxs[j], memberTop, memberW, memberH, { level: "member" });
    });
    const left = mcxs[0] - memberW / 2;
    const right = mcxs[mcxs.length - 1] + memberW / 2;
    const label = d.name.toUpperCase();
    const labelSize = 10;
    const lw = textW(label, labelSize) + labelSize * 0.6 * label.length + 14;
    const gapL = dcx - Math.max(lw / 2, 16);
    const gapR = dcx + Math.max(lw / 2, 16);
    const yb = bracketY;
    const dpath =
      `M${R1(left)} ${R1(yb - 6)} L${R1(left)} ${R1(yb - 3)} Q${R1(left)} ${R1(yb)} ${R1(left + 3)} ${R1(yb)} ` +
      `L${R1(gapL)} ${R1(yb)} M${R1(gapR)} ${R1(yb)} L${R1(right - 3)} ${R1(yb)} ` +
      `Q${R1(right)} ${R1(yb)} ${R1(right)} ${R1(yb - 3)} L${R1(right)} ${R1(yb - 6)}`;
    body += Pt(dpath, { stroke: COL.line2, sw: 1 });
    body += T(dcx, yb + 4, label, {
      size: labelSize, weight: 700, fill: COL.sub, anchor: "middle", ls: 0.5,
    });
  });

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: bodyW + 40, pad: 20 });
}

// --- org-chart-left-right-elbow-initials-rows -------------------------------

export function orgElbow(spec) {
  const raw = arr(spec.nodes, "nodes", 3, 20).map((n, i) => {
    const o = obj(n, `nodes[${i}]`);
    const node = {
      id: reqStr(o.id, `nodes[${i}].id`, 24),
      parent: o.parent == null || o.parent === "" ? null : reqStr(o.parent, `nodes[${i}].parent`, 24),
      name: str(o.name, "", 28),
      role: reqStr(o.role, `nodes[${i}].role`, 36),
      icon: str(o.icon, "", 64),
    };
    if (!node.name && !node.icon) throw new Error("У узла должны быть имя или иконка");
    return node;
  });
  const ids = new Set();
  for (const n of raw) {
    if (ids.has(n.id)) throw new Error(`Повторяющийся id: ${n.id}`);
    ids.add(n.id);
  }
  const roots = raw.filter((n) => !n.parent);
  if (roots.length !== 1) throw new Error("Нужен ровно один корневой узел без parent");
  const root = roots[0];
  const byId = new Map(raw.map((n) => [n.id, { ...n, children: [], depth: 0 }]));
  raw.forEach((n) => {
    if (!n.parent) return;
    if (n.id === n.parent) throw new Error("Узел не может быть родителем самому себе");
    const p = byId.get(n.parent);
    if (!p) throw new Error(`Не найден родитель: ${n.parent}`);
    p.children.push(byId.get(n.id));
  });
  const rootN = byId.get(root.id);
  // Глубина, обход в ширину; проверка циклов и лимитов.
  let maxDepth = 0;
  const queue = [rootN];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur.id)) throw new Error("Цикл в иерархии узлов");
    seen.add(cur.id);
    if (cur.children.length > 6) throw new Error("У одного руководителя максимум 6 подчинённых");
    maxDepth = Math.max(maxDepth, cur.depth);
    if (cur.depth >= 4 && cur.children.length) throw new Error("Максимум 4 уровня иерархии");
    for (const c of cur.children) {
      c.depth = cur.depth + 1;
      queue.push(c);
    }
  }
  if (seen.size !== raw.length) throw new Error("Часть узлов не связана с корнем");

  // Ширины колонок.
  const colW = [0, 0, 0, 0];
  const nameLine = new Map();
  const roleLines = new Map();
  const textMax = 176;
  const visit = (n) => {
    const name = n.name ? wrapText(n.name, textMax, 13, 1)[0] : "";
    const rlines = wrapText(n.role, textMax, 11, 2);
    nameLine.set(n.id, name);
    roleLines.set(n.id, rlines);
    const tw = Math.max(name ? textW(name, 13) : 0, ...rlines.map((l) => textW(l, 11)));
    colW[n.depth] = Math.max(colW[n.depth], Math.min(272, Math.max(176, Math.ceil(tw) + 66 + 14)));
    n.children.forEach(visit);
  };
  visit(rootN);

  // Tidy-раскладка по вертикали (листья в порядке обхода).
  const pitch = 102;
  const cardH = 90;
  let cursor = 0;
  const pos = new Map();
  const place = (n) => {
    n.x = 0;
    if (!n.children.length) {
      n.y = cursor;
      cursor += pitch;
      return n.y;
    }
    n.children.forEach(place);
    const first = n.children[0];
    const last = n.children[n.children.length - 1];
    n.y = (first.y + last.y) / 2;
    return n.y;
  };
  place(rootN);
  const treeH = cursor - (pitch - cardH);

  const gap = 64;
  const colX = [14, 0, 0, 0];
  for (let d = 1; d <= maxDepth; d++) {
    colX[d] = colX[d - 1] + colW[d - 1] + gap;
  }
  const panelW = colX[maxDepth] + colW[maxDepth] + 14;
  const panelH = treeH + 28;
  const bodyH = panelH + 4;

  let body = Rc(0, 0, panelW, panelH, { rx: 10, fill: COL.panel });
  const allNodes = [...byId.values()];
  allNodes.forEach((n) => {
    n.cx = colX[n.depth];
    n.cy = n.y + 14;
  });

  // Коннекторы.
  allNodes.forEach((p) => {
    if (!p.children.length) return;
    const pxRight = p.cx + colW[p.depth];
    const cyP = p.cy + cardH / 2;
    const trunkX = pxRight + gap / 2;
    const childCx = p.children[0].cx;
    body += Ln(pxRight + 8, cyP, trunkX, cyP, { stroke: COL.line2, sw: 1.5, cap: "" });
    const ys = p.children.map((c) => c.cy + cardH / 2);
    body += Ln(trunkX, Math.min(...ys), trunkX, Math.max(...ys), { stroke: COL.line2, sw: 1.5, cap: "" });
    p.children.forEach((c) => {
      body += Ln(trunkX, c.cy + cardH / 2, c.cx - 8, c.cy + cardH / 2, { stroke: COL.line2, sw: 1.5, cap: "" });
    });
    void childCx;
  });

  // Карточки.
  allNodes.forEach((n) => {
    const w = colW[n.depth];
    const x = n.cx;
    const y = n.cy;
    body += Rc(x + 0.5, y + 0.5, w - 1, cardH - 1, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
    const avatarX = x + 32;
    const avatarY = y + cardH / 2;
    body += Ci(avatarX, avatarY, 18, { fill: COL.white, stroke: COL.line2, sw: 1 });
    body += Ci(avatarX, avatarY, 14, { fill: "#e5ecfd" });
    if (n.name) {
      body += T(avatarX, avatarY + 3.8, initialsOf(n.name), {
        size: 11, weight: 700, fill: COL.blueDark, anchor: "middle",
      });
    } else {
      body += icon(n.icon, avatarX - 8, avatarY - 8, 16, COL.blueDark, 2);
    }
    const tx = x + 61.5;
    const rlines = roleLines.get(n.id);
    if (rlines.length >= 2) {
      body += T(tx, avatarY - 16.5, nameLine.get(n.id), { size: 13, weight: 700, fill: COL.ink });
      rlines.forEach((ln, k) => {
        body += T(tx, avatarY + 7.7 + k * 18, ln, { size: 11, fill: COL.mut });
      });
    } else {
      body += T(tx, avatarY - 7.5, nameLine.get(n.id), { size: 13, weight: 700, fill: COL.ink });
      body += T(tx, avatarY + 16.7, rlines[0] ?? "", { size: 11, fill: COL.mut });
    }
  });

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W: panelW + 40, pad: 20 });
}

// --- finance-fund-cash-realization ------------------------------------------

function money(v, unit) {
  const m = /^([^0-9A-Za-z]*)(.*)$/.exec(unit) ?? ["", "", unit];
  const prefix = m[1];
  const suffix = m[2];
  return `${prefix}${fmt(v, 2)}${suffix}`;
}

export function fundCash(spec) {
  const unit = reqStr(spec.unit, "unit", 10);
  const periods = arr(spec.periods, "periods", 3, 10).map((p, i) => {
    const o = obj(p, `periods[${i}]`);
    return {
      label: reqStr(o.label, `periods[${i}].label`, 14),
      capitalCall: num(o.capitalCall, `periods[${i}].capitalCall`, { min: 0 }),
      distribution: num(o.distribution, `periods[${i}].distribution`, { min: 0 }),
      netAssetValue: num(o.netAssetValue, `periods[${i}].netAssetValue`, { min: 0 }),
    };
  });
  const totalPaid = periods.reduce((a, p) => a + p.capitalCall, 0);
  if (!(totalPaid > 0)) throw new Error("Хотя бы один capitalCall должен быть больше нуля");
  const totalDist = periods.reduce((a, p) => a + p.distribution, 0);
  const lastNav = periods[periods.length - 1].netAssetValue;

  const nets = [];
  let cumCall = 0;
  let cumDist = 0;
  periods.forEach((p) => {
    cumCall += p.capitalCall;
    cumDist += p.distribution;
    nets.push(cumDist - cumCall);
  });

  const bodyW = 570;
  const rightX = 338;
  const chartX0 = 16;
  const chartX1 = 303;
  const legendY = 13;
  const yTop = 49;
  const yBottom = 209;
  const zeroY = 106;
  const plotH = yBottom - yTop;

  let lo = Math.min(0, ...nets);
  let hi = Math.max(0, ...nets, ...periods.map((p) => p.distribution));
  if (lo === hi) hi = lo + 1;
  const rough = (hi - lo) / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(rough || 1)));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const axisLo = Math.floor(lo / step) * step;
  const axisHi = Math.ceil(hi / step) * step;
  const span = axisHi - axisLo || 1;
  const yOf = (v) => yBottom - ((v - axisLo) / span) * plotH;
  const zeroAt = yOf(0);

  let body = "";
  // Легенда.
  let lx = 0;
  body += T(lx, legendY, unit, { size: 10.5, weight: 700, fill: COL.sub });
  lx += textW(unit, 10.5) + 12;
  body += Ln(lx, legendY - 4.3, lx + 13, legendY - 4.3, { stroke: "#475569", sw: 5, cap: "butt" });
  lx += 17;
  body += T(lx, legendY, "Calls", { size: 10.5, fill: COL.mut });
  lx += textW("Calls", 10.5) + 12;
  body += Ln(lx, legendY - 4.3, lx + 13, legendY - 4.3, { stroke: "#94a3b8", sw: 5, cap: "butt" });
  lx += 17;
  body += T(lx, legendY, "Distributions", { size: 10.5, fill: COL.mut });
  lx += textW("Distributions", 10.5) + 16;
  body += Ln(lx, legendY - 4.3, lx + 13, legendY - 4.3, { stroke: COL.blue, sw: 2.2, cap: "butt" });
  lx += 17;
  body += T(lx, legendY, "Net cash to date", { size: 10.5, fill: COL.mut });

  // Горизонтальные линии и подписи оси.
  const gridLevels = [axisLo, 0, axisHi].filter((v, i, a) => a.indexOf(v) === i);
  gridLevels.forEach((v) => {
    const y = yOf(v);
    if (v === 0) {
      body += Ln(chartX0, y, chartX1, y, { stroke: COL.mut, sw: 1, cap: "" });
    } else {
      body += Ln(chartX0, y, chartX1, y, { stroke: COL.line2, sw: 1, dash: "2 3", cap: "" });
    }
    body += T(chartX0 - 6, y + 4.2, fmt(v, 2), { size: 10, fill: COL.mut, anchor: "end" });
  });

  // Столбцы и линия.
  const n = periods.length;
  const usableW = chartX1 - chartX0;
  const colStep = usableW / n;
  const barW = Math.min(16, colStep * 0.36);
  const xs = periods.map((_, i) => chartX0 + colStep * (i + 0.5));
  periods.forEach((p, i) => {
    const x = xs[i] - barW / 2;
    const hCall = (p.capitalCall / span) * plotH;
    const hDist = (p.distribution / span) * plotH;
    if (hCall > 0.2) body += Rc(x, zeroAt, barW, hCall, { fill: "#5b6676" });
    if (hDist > 0.2) body += Rc(x, zeroAt - hDist, barW, hDist, { fill: "#94a3b8" });
    body += T(xs[i], yBottom + 20, p.label, { size: 10.5, fill: COL.mut, anchor: "middle" });
  });
  const netPts = xs.map((x, i) => [x, yOf(nets[i])]);
  const netD = netPts.map((p, i) => `${i === 0 ? "M" : "L"}${R1(p[0])} ${R1(p[1])}`).join(" ");
  body += Pt(netD, { stroke: COL.white, sw: 4.8 });
  body += Pt(netD, { stroke: COL.blue, sw: 2.6 });
  netPts.forEach(([x, y]) => {
    body += Ci(x, y, 5.1, { fill: COL.white });
    body += Ci(x, y, 3.2, { fill: COL.white, stroke: COL.blue, sw: 1.6 });
  });

  // Closing NAV.
  const navY = 242;
  body += Ln(chartX0, navY, chartX1, navY, { stroke: COL.line2, sw: 1, cap: "" });
  body += T(chartX0, navY + 21.3, `Closing NAV (${unit})`, { size: 10.5, weight: 700, fill: COL.sub });
  periods.forEach((p, i) => {
    body += T(xs[i], navY + 45.3, fmt(p.netAssetValue, 2), {
      size: 10.5, weight: 600, fill: COL.ink, anchor: "middle",
    });
  });

  // Правая панель мультипликаторов.
  body += Ln(321, 1, 321, 295, { stroke: COL.line2, sw: 1, cap: "" });
  const dpi = totalDist / totalPaid;
  const rvpi = lastNav / totalPaid;
  const tvpi = (totalDist + lastNav) / totalPaid;
  const blocks = [
    { label: "DPI", value: `${fmt(dpi, 2)}×`, note: `${money(totalDist, unit)} distributed` },
    { label: "RVPI", value: `${fmt(rvpi, 2)}×`, note: `${money(lastNav, unit)} closing NAV` },
    { label: "TVPI", value: `${fmt(tvpi, 2)}×`, note: `${money(totalPaid, unit)} paid in` },
  ];
  blocks.forEach((b, i) => {
    const y = 17 + i * 78;
    body += T(rightX, y, b.label, { size: 10, weight: 700, fill: COL.mut, ls: 0.8 });
    body += T(rightX, y + 22.5, b.value, { size: 19, weight: 800, fill: COL.ink });
    body += T(rightX, y + 46.7, b.note, { size: 10.5, fill: COL.mut });
  });
  body += T(rightX, bodyH61(), "Multiples rounded to two decimals", { size: 9.5, fill: COL.mut });

  return card(spec, 300, `<g transform="translate(20 0)">${body}</g>`, { W: 610, pad: 20 });
}

function bodyH61() {
  return 251.3;
}

void clamp;
void esc;
