// Модели. ЗАКОН ПРОЕКТА: любой запрос к нейросети выполняет ТОЛЬКО телефон
// (phone/agent.mjs). Сервер не хранит ключ NVIDIA и не обращается к моделям
// напрямую — всё уходит релеем (lib/relay.js). Здесь только выбор модели.
import { db } from "sdk";
import { eq } from "sdk/db";
import { settings } from "../schema.js";
import { DEFAULT_MODEL, THINKING_EFFORT, MODEL_OPTIONS } from "./config.js";
import { relayJson } from "./relay.js";

export async function getSettingOr(key, fallback) {
  try {
    const row = await db
      .select()
      .from(settings)
      .where(eq(settings.key, key))
      .get();
    const v = row?.value?.trim();
    return v ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

// Одна модель на весь диалог (переопределяется настройкой DEFAULT_MODEL).
export function getChatModel() {
  return getSettingOr("DEFAULT_MODEL", DEFAULT_MODEL);
}

// Бюджет размышлений (переопределяется настройкой THINKING_EFFORT).
export function getThinkingEffort() {
  return getSettingOr("THINKING_EFFORT", THINKING_EFFORT);
}

// Список моделей для Mini App (значок «S»): id, названия, уровни, окно.
export function getModelOptions() {
  return {
    models: MODEL_OPTIONS.map(
      ({ id, title, short, efforts, defaultEffort, contextWindow }) => ({
        id,
        title,
        short,
        efforts,
        defaultEffort,
        contextWindow,
      }),
    ),
  };
}

// Выбор хода: пара (model, effort) от клиента. Валидируется по MODEL_OPTIONS —
// произвольные id к телефону не уходят. Пусто/неверно — глобальные настройки
// (как до появления выбора модели), уровень приводится к набору модели.
export async function resolveSelection({ model, effort } = {}) {
  const option = MODEL_OPTIONS.find(
    (m) => m.id === String(model ?? "").trim(),
  );
  const eff = String(effort ?? "").trim();
  if (option) {
    return {
      model: option.id,
      effort: option.efforts.includes(eff) ? eff : option.defaultEffort,
    };
  }
  const globalModel = await getChatModel();
  const globalEffort = await getThinkingEffort();
  const custom = MODEL_OPTIONS.find((m) => m.id === globalModel);
  const allowed = custom
    ? custom.efforts
    : ["low", "medium", "high", "xhigh", "max"];
  return {
    model: globalModel,
    effort: allowed.includes(eff) ? eff : globalEffort,
  };
}

// Список моделей — служебный JSON-запрос, тоже только через телефон.
export async function listModels() {
  const data = await relayJson("/models");
  return {
    count: data?.data?.length ?? 0,
    ids: (data?.data ?? []).map((m) => m.id).sort(),
  };
}
