import {
  COL, arr, card, clamp, esc, fitSize, fmt, num, obj, reqStr, str, textW, wrapText,
  Rc, Ln, Ci, Pt, T, R1,
} from "./core.js";
import { iconTile } from "./icons.js";

// --- scorecard-table-rating-dots-total-chips --------------------------------

export function scorecardTable(spec) {
  const candidateLabel = str(spec.candidateLabel, "Option", 20);
  const scoreMax = Math.round(num(spec.scoreMax, "scoreMax", { min: 3, max: 5 }));
  if (![3, 4, 5].includes(scoreMax)) throw new Error("scoreMax должен быть 3, 4 или 5");
  const criteria = arr(spec.criteria, "criteria", 2, 5).map((c, i) =>
    reqStr(c, `criteria[${i}]`, 20),
  );
  const nCrit = criteria.length;
  const candidates = arr(spec.candidates, "candidates", 2, 8).map((c, i) => {
    const o = obj(c, `candidates[${i}]`);
    const scores = arr(o.scores, `candidates[${i}].scores`, nCrit, nCrit).map((v, k) => {
      const n = num(v, `candidates[${i}].scores[${k}]`, { min: 0, max: scoreMax });
      if (!Number.isInteger(n)) throw new Error("Оценки должны быть целыми числами");
      return n;
    });
    return {
      name: reqStr(o.name, `candidates[${i}].name`, 28),
      description: str(o.description, "", 36),
      scores,
    };
  });
  const names = candidates.map((c) => c.name);
  if (new Set(names).size !== names.length) throw new Error("Имена кандидатов должны быть уникальными");
  const totals = candidates.map((c) => c.scores.reduce((a, v) => a + v, 0));
  const maxTotal = Math.max(...totals);

  const W = 690;
  const bodyW = 650;
  const headerH = 45;
  const rowH = 68;
  const tableH = headerH + candidates.length * rowH + 13;
  const critStep = Math.min(104, (bodyW - 166 - 72) / Math.max(1, nCrit));
  const totalCx = bodyW - 40.5;

  let body = Rc(0.5, 0.5, bodyW - 1, tableH - 1, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });
  body += T(14, 28.5, candidateLabel, { size: 11, weight: 700, fill: COL.sub });
  criteria.forEach((c, j) => {
    const x = 166 + j * critStep;
    body += T(x, 28.5, wrapText(c, critStep - 8, 11, 1)[0], {
      size: fitSize(c, critStep - 8, 11, 8.5), weight: 600, fill: COL.sub,
    });
  });
  body += T(totalCx, 28.5, "Total", { size: 11, weight: 700, fill: COL.sub, anchor: "middle" });
  body += Ln(14, headerH, bodyW - 14, headerH, { stroke: COL.line2, sw: 1, cap: "" });

  candidates.forEach((c, i) => {
    const top = headerH + i * rowH;
    const cy = top + 34;
    if (i > 0) {
      body += Ln(14, top, bodyW - 14, top, { stroke: COL.line, sw: 1, cap: "" });
    }
    body += T(14, top + 27.5, wrapText(c.name, 140, 13, 1)[0], {
      size: fitSize(c.name, 140, 13, 9.5), weight: 700, fill: COL.ink,
    });
    if (c.description) {
      body += T(14, top + 51.5, wrapText(c.description, 142, 10.5, 1)[0], {
        size: fitSize(c.description, 142, 10.5, 8.5), fill: COL.mut,
      });
    }
    c.scores.forEach((score, j) => {
      const x0 = 166 + j * critStep + 5;
      for (let k = 0; k < scoreMax; k++) {
        const cx = x0 + k * 16;
        if (k < score) {
          body += Ci(cx, cy, 5, { fill: COL.blue });
        } else {
          body += Ci(cx, cy, 4.25, { fill: "none", stroke: COL.blue, sw: 1.5 });
        }
      }
    });
    const totalStr = `${totals[i]}/${scoreMax * nCrit}`;
    const chipW = Math.max(53, Math.ceil(textW(totalStr, 11.5)) + 22);
    const best = totals[i] === maxTotal;
    body += Rc(totalCx - chipW / 2, cy - 11, chipW, 22, {
      rx: 11, fill: best ? COL.blue : "#e5ecfd",
    });
    body += T(totalCx, cy + 4, totalStr, {
      size: 11.5, weight: 700, fill: best ? COL.white : COL.blueDark, anchor: "middle",
    });
  });

  return card(spec, tableH, `<g transform="translate(20 0)">${body}</g>`, { W, pad: 20 });
}

// --- feature-table-raised-column-marks --------------------------------------

export function featureTable(spec) {
  const columns = arr(spec.columns, "columns", 2, 4).map((c, i) => {
    const o = obj(c, `columns[${i}]`);
    return {
      name: reqStr(o.name, `columns[${i}].name`, 24),
      description: str(o.description, "", 32),
    };
  });
  const rowsSpec = arr(spec.rows, "rows", 3, 12).map((r, i) => {
    const o = obj(r, `rows[${i}]`);
    return {
      feature: reqStr(o.feature, `rows[${i}].feature`, 48),
      group: str(o.group, "", 24),
    };
  });
  const nCols = columns.length;
  const nRows = rowsSpec.length;
  const cellsRaw = arr(spec.cells, "cells", nRows * nCols, nRows * nCols);
  const cellMap = new Map();
  cellsRaw.forEach((c, i) => {
    const o = obj(c, `cells[${i}]`);
    const row = Math.round(num(o.row, `cells[${i}].row`, { min: 0, max: nRows - 1 }));
    const column = Math.round(num(o.column, `cells[${i}].column`, { min: 0, max: nCols - 1 }));
    const kind = reqStr(o.kind, `cells[${i}].kind`, 12);
    if (!["check", "partial", "dash", "text"].includes(kind)) {
      throw new Error(`Неизвестный вид ячейки: ${kind}`);
    }
    const key = `${row}:${column}`;
    if (cellMap.has(key)) throw new Error("Ячейка указана дважды");
    let text = "";
    if (kind === "text") {
      text = reqStr(o.text, `cells[${i}].text`, 20);
    }
    cellMap.set(key, { kind, text });
  });
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      if (!cellMap.has(`${r}:${c}`)) {
        throw new Error(`Не хватает ячейки для строки ${r}, колонки ${c}`);
      }
    }
  }
  const hasPartial = [...cellMap.values()].some((c) => c.kind === "partial");
  const partialLabel = hasPartial ? str(spec.partialLabel, "Partial", 32) : "";
  let highlight = null;
  if (spec.highlight != null) {
    const h = obj(spec.highlight, "highlight");
    const col = Math.round(num(h.column, "highlight.column", { min: 0, max: nCols - 1 }));
    highlight = { column: col, label: reqStr(h.label, "highlight.label", 16) };
  }

  const W = 626;
  const bodyW = 586;
  const padX = 14;
  const maxFeatureW = Math.max(...rowsSpec.map((r) => textW(r.feature, 12.5)));
  const featW = clamp(Math.ceil(maxFeatureW) + 30, 120, 216);
  const optW = (bodyW - padX * 2 - featW) / nCols;
  const colLeft = columns.map((_, i) => padX + featW + i * optW);
  const colCx = colLeft.map((x) => x + optW / 2);

  const baseTop = highlight ? 24 : 0;
  const headerH = 68.5;
  const sepX = padX;
  const sepRight = bodyW - padX;

  // Раскладка строк: группы и обычные строки.
  const rowLayout = [];
  let y = baseTop + headerH;
  let prevGroup = null;
  rowsSpec.forEach((r, idx) => {
    const grp = r.group && r.group !== prevGroup ? r.group : "";
    if (grp) {
      rowLayout.push({ type: "group", label: grp, y: y + 26.54 });
      y += 37.5;
      prevGroup = r.group;
    } else if (r.group) {
      prevGroup = r.group;
    }
    const centerY = y + 24.5;
    rowLayout.push({ type: "row", index: idx, centerY });
    y += 50;
    rowLayout.push({ type: "sep", y });
  });
  // Убираем финальный разделитель и считаем высоту таблицы.
  if (rowLayout.length && rowLayout[rowLayout.length - 1].type === "sep") {
    rowLayout.pop();
  }
  const tableBottom = baseTop + headerH + 0;
  void tableBottom;
  const lastRow = rowLayout[rowLayout.length - 1];
  const contentBottom = lastRow ? (lastRow.type === "row" ? lastRow.centerY + 25.5 : lastRow.y + 22) : baseTop + headerH;
  const tableH = contentBottom + 13 - baseTop;
  const footerGap = highlight ? 12 : 0;

  let body = "";
  // Фон таблицы.
  body += Rc(0.5, baseTop + 0.5, bodyW - 1, tableH - 1, { rx: 10, fill: COL.white, stroke: COL.line, sw: 1 });

  // Приподнятая колонка и плашка.
  let hlLeft = null;
  let hlRight = null;
  if (highlight) {
    const col = highlight.column;
    hlLeft = colLeft[col];
    hlRight = colLeft[col] + optW;
    body += Rc(hlLeft - 0.5, baseTop - 12, optW + 1, tableH + 24, {
      rx: 10, fill: "#e5ecfd", stroke: COL.line, sw: 1,
    });
    const label = highlight.label;
    const pw = Math.max(64, Math.ceil(textW(label, 11.5)) + 24);
    const pcx = hlLeft + optW / 2;
    body += Rc(pcx - pw / 2, 0, pw, 22, { rx: 11, fill: "#e5ecfd" });
    body += T(pcx, 15.3, wrapText(label, pw - 16, 11.5, 1)[0], {
      size: fitSize(label, pw - 16, 11.5, 9), weight: 700, fill: COL.blueDark, anchor: "middle",
    });
  }

  // Шапка.
  const headerNameY = baseTop + 28;
  const headerDescY = baseTop + 52;
  columns.forEach((c, i) => {
    const x = colLeft[i] + padX;
    body += T(x, headerNameY, wrapText(c.name, optW - padX * 2, 12.5, 1)[0], {
      size: fitSize(c.name, optW - padX * 2, 12.5, 9.5), weight: 700, fill: COL.ink,
    });
    if (c.description) {
      body += T(x, headerDescY, wrapText(c.description, optW - padX * 2, 10.5, 1)[0], {
        size: fitSize(c.description, optW - padX * 2, 10.5, 8), fill: COL.mut,
      });
    }
  });

  // Разделители строк с разрывом вокруг приподнятой колонки.
  const drawSep = (sy) => {
    if (!highlight) {
      body += Ln(sepX, sy, sepRight, sy, { stroke: COL.line2, sw: 1, cap: "" });
      return;
    }
    const gap = 7;
    body += Ln(sepX, sy, hlLeft - gap, sy, { stroke: COL.line2, sw: 1, cap: "" });
    body += Ln(hlLeft + gap, sy, hlRight - gap, sy, { stroke: COL.line2, sw: 1, cap: "" });
    body += Ln(hlRight + gap, sy, sepRight, sy, { stroke: COL.line2, sw: 1, cap: "" });
  };
  drawSep(baseTop + headerH);

  // Строки.
  rowLayout.forEach((item) => {
    if (item.type === "sep") {
      drawSep(item.y);
    } else if (item.type === "group") {
      body += T(padX, item.y, wrapText(item.label, featW, 12.5, 1)[0], {
        size: fitSize(item.label, featW, 12.5, 9.5), weight: 700, fill: COL.sub,
      });
    } else {
      const r = rowsSpec[item.index];
      const cy = item.centerY;
      body += T(padX, cy + 4.7, wrapText(r.feature, featW - 4, 12.5, 1)[0], {
        size: fitSize(r.feature, featW - 4, 12.5, 9), fill: COL.sub,
      });
      columns.forEach((_, ci) => {
        const cell = cellMap.get(`${item.index}:${ci}`);
        const cx = colCx[ci];
        if (cell.kind === "text") {
          const maxW = optW - padX * 2;
          const lines = wrapText(cell.text, maxW, 12, 1);
          body += T(colLeft[ci] + padX, cy + 4.7, lines[0], {
            size: fitSize(cell.text, maxW, 12, 8.5), fill: COL.sub,
          });
        } else {
          const id = cell.kind === "check" ? "check" : cell.kind === "dash" ? "dash" : "help";
          body += iconTile(id, cx - 18, cy - 18, 36);
        }
      });
    }
  });

  let bodyH = baseTop + tableH + footerGap;
  if (hasPartial) {
    const fy = baseTop + tableH + footerGap + 12.5;
    body += iconTile("help", padX, fy, 36);
    body += T(padX + 48, fy + 22.5, wrapText(partialLabel, bodyW - 80, 12, 1)[0], {
      size: 12, fill: COL.sub,
    });
    bodyH = fy + 36 + 2;
  }
  void headerNameY;

  return card(spec, bodyH, `<g transform="translate(20 0)">${body}</g>`, { W, pad: 20 });
}

void esc;
void fmt;
void R1;
void Pt;
