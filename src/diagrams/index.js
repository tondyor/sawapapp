// Реестр всех визуализаций SAWAP: slug → рендерер.
// Рендерер получает разобранный spec (объект с title/subtext + данные)
// и возвращает строку <svg>.
import { extrudedDonut, fillCylinders, growingPies } from "./isometric.js";
import {
  chartLine,
  chartLollipop,
  chartCapacityGrid,
  chartMarketSizing,
  chartRoundPerson,
  chartWaffle,
} from "./charts.js";
import {
  statsDividedGrid,
  statsSparklineTable,
  statsTrendCards,
} from "./stats.js";
import {
  numberedRing,
  headProfileRing,
  footprintTrail,
  elevationProfile,
} from "./process.js";
import {
  hierarchicalDonut,
  orgPortraits,
  orgElbow,
  fundCash,
} from "./hierarchy.js";
import { scorecardTable, featureTable } from "./tables.js";
import { mapCircles } from "./map.js";
import { costedBom } from "./manufacturing.js";
import { DiagramError, str } from "./core.js";

export const RENDERERS = {
  "manufacturing-costed-bom": costedBom,
  "map-point-proportional-circles": mapCircles,
  "chart-isometric-extruded-donut-share-slices": extrudedDonut,
  "chart-line-points-common-axis": chartLine,
  "chart-lollipop-shared-axis-end-values": chartLollipop,
  "chart-isometric-growing-pies-lifted-share-wedge": growingPies,
  "chart-isometric-fill-level-cylinders-percent-of-target": fillCylinders,
  "chart-capacity-glass-load-grid": chartCapacityGrid,
  "cycle-numbered-ring-side-cards": numberedRing,
  "cycle-head-profile-ring": headProfileRing,
  "journey-footprint-trail": footprintTrail,
  "journey-trail-elevation-profile-flagged-camps": elevationProfile,
  "scorecard-table-rating-dots-total-chips": scorecardTable,
  "feature-table-raised-column-marks": featureTable,
  "org-chart-left-right-elbow-initials-rows": orgElbow,
  "org-chart-department-portraits": orgPortraits,
  "chart-hierarchical-donut-breakdown": hierarchicalDonut,
  "stats-trend-cards-sparkline-current-value": statsTrendCards,
  "stats-sparkline-table-row-scaled-trends-derived-change": statsSparklineTable,
  "stats-divided-grid-side-icon-values": statsDividedGrid,
  "finance-fund-cash-realization": fundCash,
  "chart-waffle-small-multiples-grid": chartWaffle,
  "chart-round-person-unit-field": chartRoundPerson,
  "chart-market-sizing-nested-area-circles-callouts": chartMarketSizing,
};

export const DIAGRAM_TYPES = Object.keys(RENDERERS);

export function renderDiagram(slug, spec) {
  const fn = RENDERERS[slug];
  if (!fn) throw new DiagramError(`Неизвестный тип диаграммы: ${slug}`);
  return fn(spec);
}

const fenceRe = () => /```diagram\s*\r?\n([\s\S]*?)```/g;

// Разбивает текст сообщения на куски: markdown и блоки диаграмм.
// Блок — ```diagram <JSON> ```. Незакрытый тестовый блок (стрим ещё пишет)
// отбрасывается: сырой JSON/признаки модели пользователю не показываем.
export function splitDiagramBlocks(text) {
  const s = String(text ?? "");
  const parts = [];
  const re = fenceRe();
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) parts.push({ kind: "md", content: s.slice(last, m.index) });
    const raw = m[1].trim();
    let spec = null;
    let error = null;
    try {
      const j = JSON.parse(raw);
      if (j && typeof j === "object" && !Array.isArray(j)) {
        const { type, ...rest } = j;
        spec = { type: String(type ?? "").trim(), ...rest };
      } else {
        error = "Блок диаграммы: ожидался JSON-объект";
      }
    } catch (e) {
      error = "Блок диаграммы: не разобрался как JSON";
    }
    if (spec && !spec.type) error = "Блок диаграммы: нет поля type";
    if (error) error = error.replace("Блок диаграммы:", "Diagram:");
    parts.push({ kind: "diagram", raw, spec, error });
    last = m.index + m[0].length;
  }
  if (last < s.length) {
    const tail = s.slice(last);
    const cut = tail.indexOf("```diagram");
    const md = cut >= 0 ? tail.slice(0, cut) : tail;
    if (md.trim()) parts.push({ kind: "md", content: md });
  }
  return parts.filter((p) => p.kind === "diagram" || p.content.trim());
}

// Результирующая строка <svg> для блока диаграммы, или объект с ошибкой.
export function renderDiagramPart(part) {
  if (!part || part.kind !== "diagram") return null;
  if (part.error) return { error: part.error };
  const type = str(part.spec?.type, "", 80);
  if (!RENDERERS[type]) return { error: `Неизвестный тип диаграммы: ${type || "(пусто)"}` };
  const { type: _type, ...rest } = part.spec;
  try {
    const svg = renderDiagram(type, rest);
    return { svg };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}
