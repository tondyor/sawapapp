// Выбор модели и уровня рассуждений (меню «+» → «Модели» в композере).
// Список моделей живёт на сервере (endpoints/modelOptions) и кэшируется в
// localStorage; фолбэк — вшитая копия, чтобы меню работало и без связи.
import { fetchModelOptions } from "./api.js";

// v2: изменились названия/порядок моделей — старый кэш сбрасываем.
const OPTIONS_KEY = "sawap.modelOptions.v2";
const SELECT_KEY = "sawap.modelSelect.v1";

// Подписи уровней рассуждений: одинаковые для всех моделей, по порядку
// значений efforts (сами значения для reasoning_effort в API не меняются).
export const EFFORT_LABELS = ["mini", "medium", "max"];

export const FALLBACK_OPTIONS = [
  {
    id: "z-ai/glm-5.3-flash",
    title: "Optima 1.0.1",
    short: "Optima 1.0.1",
    efforts: ["low", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    title: "Service 1.0.1",
    short: "Service 1.0.1",
    efforts: ["none", "low", "high"],
    defaultEffort: "high",
    contextWindow: 262144,
  },
  {
    id: "thinkingmachines/inkling-2-mini",
    title: "Base 1.0.1",
    short: "Base 1.0.1",
    efforts: ["minimal", "high", "max"],
    defaultEffort: "high",
  },
];

// Отображаемое название уровня по его значению в efforts модели.
export function effortLabel(efforts, effort) {
  const i = Array.isArray(efforts) ? efforts.indexOf(effort) : -1;
  return i >= 0 ? EFFORT_LABELS[i] ?? effort : effort;
}

// То же по id модели (для подписи под ответом).
export function effortLabelForModel(options, modelId, effort) {
  if (!effort) return null;
  const opt =
    (options ?? []).find((m) => m.id === modelId) ??
    FALLBACK_OPTIONS.find((m) => m.id === modelId);
  return opt ? effortLabel(opt.efforts, effort) : effort;
}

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

// Сброс сохранённого выбора — модель удалена из списка (см. App.jsx).
export function clearSelection() {
  try {
    localStorage.removeItem(SELECT_KEY);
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
