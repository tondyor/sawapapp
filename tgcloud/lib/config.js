// Конфигурация SAWAP: один режим, одна модель, обычный диалог с LLM.
// Любой вызов модели выполняет ТОЛЬКО телефон (lib/relay.js); ключ NVIDIA
// на сервере не хранится.
export const ADMIN_TG_IDS = [1707415385];

// Не-секретные настройки, которые можно менять без деплоя (adminSetSetting).
export const ALLOWED_SETTING_KEYS = ["DEFAULT_MODEL", "THINKING_EFFORT", "JOB_QUEUE_ENABLED", "JOB_QUEUE_ACCEPTING"];

// Стиль общения и тон (профиль пользователя): РОВНО одно из трёх значений.
// Постороннее значение в колонку не попадает: whitelist проверяют и
// эндпоинт сохранения, и чтение в me.js. null = пользователь не выбирал.
export const CHAT_STYLES = ["friendly", "pragmatic", "work"];

// Единственная модель для всего диалога (build.nvidia.com/z-ai/glm-5-3-flash,
// точный id в NVIDIA API — z-ai/glm-5.3-flash, проверено по /models).
// Значение можно переопределить настройкой DEFAULT_MODEL в БД.
export const DEFAULT_MODEL = "z-ai/glm-5.3-flash";

// Один общий режим вместо агентов: один системный промпт.
export const SYSTEM_PROMPT = [
  "Ты — SAWAP, дружелюбный и полезный ассистент в Telegram.",
  "Отвечай на языке вопроса пользователя. Будь конкретным и по делу,",
  "без воды и лишних вступлений. Форматируй ответ markdown'ом,",
  "если это уместно (списки, таблицы, код).",
].join(" ");

export const MAX_HISTORY_MESSAGES = 24;
export const MAX_MESSAGE_CHARS = 6e3;
export const MAX_OUTPUT_TOKENS = 8192;
export const TEMPERATURE = 0.7;

// Параметры генерации по уровню рассуждений (позиция в efforts модели):
// выше уровень — ниже температура (точнее/детерминированнее) и больше
// бюджет токенов (reasoning-токены делят его с ответом). Значения задал
// владелец (28.12.2026). Потолок 131072 — лимит Nemotron на хостеде; у GLM
// это предел модели (хостед верхнюю границу в схеме не задаёт), у Inkling
// потолок хостеда не документирован — при отказе API ход честно падает
// с ошибкой. MAX_OUTPUT_TOKENS/TEMPERATURE выше — фолбэк для служебных
// ходов и случаев, когда профиль не найден.
export const EFFORT_PARAMS = [
  { temperature: 0.9, maxTokens: 8192 }, // mini
  { temperature: 0.6, maxTokens: 24576 }, // medium
  { temperature: 0.4, maxTokens: 131072 }, // max
];

// Профиль (model, effort) → EFFORT_PARAMS по позиции effort в наборе
// модели. Неизвестная модель или уровень вне её набора — null.
export function effortParamsFor(modelId, effort) {
  const option = MODEL_OPTIONS.find((m) => m.id === String(modelId ?? ""));
  if (!option) return null;
  const idx = option.efforts.indexOf(String(effort ?? ""));
  return idx >= 0 ? (EFFORT_PARAMS[idx] ?? null) : null;
}

// Бюджет размышлений (reasoning_effort), если пользователь не выбрал своё.
// По умолчанию high; меняется настройкой THINKING_EFFORT без деплоя.
export const THINKING_EFFORT = "high";

// Модели, доступные в Mini App (меню «+» → «Модели» в композере).
// Источник значений reasoning_effort — API reference на build.nvidia.com:
// у GLM только low/high/max (medium и xhigh эндпоинт не принимает),
// у Inkling — none/minimal/low/medium/high/xhigh/max (полный enum),
// у Nemotron 3.5 Super VL — none/low/high (схема ChatRequest).
// В интерфейсе три уровня называются одинаково — mini / medium / max
// (по порядку efforts модели); в API значения уходят как есть.
// Пользовательский выбор хода валидируется по этому списку (resolveSelection
// в nvidia.js); произвольные id моделей к телефону не уходят.
export const MODEL_OPTIONS = [
  {
    id: "z-ai/glm-5.3-flash",
    title: "Optima 1.0.1",
    short: "Optima 1.0.1",
    efforts: ["low", "high", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    // build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b: точный id —
    // из схемы ChatRequest API reference. VL-модель: читает картинки
    // (image_url). Хостед-деплой — 262 144 токена контекста (у весов до 1M).
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    title: "Service 1.0.1",
    short: "Service 1.0.1",
    efforts: ["none", "low", "high"],
    defaultEffort: "high",
    contextWindow: 262144,
  },
  {
    // build.nvidia.com/thinkingmachines/inkling-2-mini: у модели 7 уровней
    // (none…max), в UI показываем три — minimal/high/max (решение владельца).
    // Дефолт схемы API — high.
    id: "thinkingmachines/inkling-2-mini",
    title: "Base 1.0.1",
    short: "Base 1.0.1",
    efforts: ["minimal", "high", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
];

export const APP_URL = "https://app8872967138.tgcloud.ai/";
export const BOT_COMMANDS = [
  { command: "start", description: "Запуск" },
  { command: "new", description: "Новый диалог" },
  { command: "help", description: "Помощь" },
];
