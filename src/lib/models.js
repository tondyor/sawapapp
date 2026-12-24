// Выбор модели и уровня рассуждений (значок «S» слева от «+» в композере).
// Список моделей живёт на сервере (endpoints/modelOptions) и кэшируется в
// localStorage; фолбэк — вшитая копия, чтобы шторка работала и без связи.
import { fetchModelOptions } from "./api.js";

const OPTIONS_KEY = "sawap.modelOptions.v1";
const SELECT_KEY = "sawap.modelSelect.v1";

export const FALLBACK_OPTIONS = [
  {
    id: "z-ai/glm-5.3-flash",
    title: "GLM-5.3-Flash",
    short: "GLM-5.3",
    efforts: ["low", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "minimaxai/minimax-m3.1-flash",
    title: "MiniMax-M3.1-Flash",
    short: "MiniMax",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "thinkingmachines/inkling-2-small",
    title: "Inkling 2 Small",
    short: "Inkling",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "thinkingmachines/inkling-2-mini",
    title: "Inkling 2 Mini",
    short: "Inkling Mini",
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    title: "Kimi K3.1 Pro",
    short: "Kimi K3.1",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    title: "Nemotron 3.5 Super VL",
    short: "Nemotron",
    efforts: ["none", "low", "high"],
    defaultEffort: "high",
    contextWindow: 262144,
  },
];

export function loadCachedOptions() {
  try {
    const raw = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "null");
    if (Array.isArray(raw?.models) && raw.models.length) return raw.models;
  } catch (_) {}
  return FALLBACK_OPTIONS;
}

export async function refreshModelOptions() {
  try {
    const res = await fetchModelOptions();
    if (Array.isArray(res?.models) && res.models.length) {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(res));
      return res.models;
    }
  } catch (_) {}
  return loadCachedOptions();
}

// Сохранённый выбор: { model, effort } или null (тогда — серверные дефолты).
export function loadSelection() {
  try {
    const raw = JSON.parse(localStorage.getItem(SELECT_KEY) ?? "null");
    if (raw && typeof raw.model === "string" && typeof raw.effort === "string")
      return raw;
  } catch (_) {}
  return null;
}

export function saveSelection(model, effort) {
  try {
    localStorage.setItem(SELECT_KEY, JSON.stringify({ model, effort }));
  } catch (_) {}
}

// Выбор приводится к набору выбранной модели: у GLM, например, нет medium.
export function clampEffort(options, model, effort) {
  const opt =
    options.find((m) => m.id === model) ??
    options.find((m) => m.id === FALLBACK_OPTIONS[0].id) ??
    FALLBACK_OPTIONS[0];
  return opt.efforts.includes(effort) ? effort : opt.defaultEffort;
}

// Короткое имя модели для подписи под ответом (meta.model).
export function shortModelName(options, id) {
  if (!id) return null;
  const opt = options.find((m) => m.id === id);
  if (opt) return opt.short || opt.title;
  const fb = FALLBACK_OPTIONS.find((m) => m.id === id);
  if (fb) return fb.short || fb.title;
  return id.replace(/^[^/]+\//, "");
}

// Окно контекста выбранной модели (из MODEL_OPTIONS; у всех — 1M,
// у Nemotron — 262 144).
export function contextWindowOf(options, modelId) {
  const opt =
    options.find((m) => m.id === modelId) ??
    options[0] ??
    FALLBACK_OPTIONS[0];
  return opt?.contextWindow ?? 1e6;
}

// 12400 -> "12.4k", 1200000 -> "1.2M", 999 -> "999"
export function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return trimZeros((v / 1e6).toFixed(2)) + "M";
  if (v >= 1e3) return trimZeros((v / 1e3).toFixed(1)) + "k";
  return String(Math.round(v));
}

function trimZeros(s) {
  return s.replace(/\.?0+$/, "");
}
