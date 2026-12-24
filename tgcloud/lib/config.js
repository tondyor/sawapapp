// Конфигурация SAWAP: один режим, одна модель, обычный диалог с LLM.
// Любой вызов модели выполняет ТОЛЬКО телефон (lib/relay.js); ключ NVIDIA
// на сервере не хранится.
export const ADMIN_TG_IDS = [1707415385];

// Не-секретные настройки, которые можно менять без деплоя (adminSetSetting).
export const ALLOWED_SETTING_KEYS = ["DEFAULT_MODEL", "THINKING_EFFORT"];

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

// Бюджет размышлений (reasoning_effort), если пользователь не выбрал своё.
// По умолчанию high; меняется настройкой THINKING_EFFORT без деплоя.
export const THINKING_EFFORT = "high";

// Модели, доступные в Mini App (значок «S» слева от «+» в композере).
// Источник значений reasoning_effort — API reference на build.nvidia.com:
// у GLM только low/high/max (medium и xhigh эндпоинт не принимает),
// у MiniMax и Inkling — low/medium/high/xhigh/max,
// у Nemotron 3.5 Super VL — none/low/high (схема ChatRequest).
// Пользовательский выбор хода валидируется по этому списку (resolveSelection
// в nvidia.js); произвольные id моделей к телефону не уходят.
export const MODEL_OPTIONS = [
  {
    id: "z-ai/glm-5.3-flash",
    title: "GLM-5.3-Flash",
    short: "GLM-5.3",
    efforts: ["low", "high", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    id: "minimaxai/minimax-m3.1-flash",
    title: "MiniMax-M3.1-Flash",
    short: "MiniMax",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    id: "thinkingmachines/inkling-2-small",
    title: "Inkling 2 Small",
    short: "Inkling",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    // build.nvidia.com/thinkingmachines/inkling-2-mini: полный enum
    // reasoning_effort из API reference (none…max), дефолт схемы high.
    id: "thinkingmachines/inkling-2-mini",
    title: "Inkling 2 Mini",
    short: "Inkling Mini",
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    title: "Kimi K3.1 Pro",
    short: "Kimi K3.1",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 1e6,
  },
  {
    // build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b: точный id —
    // из схемы ChatRequest API reference. VL-модель: читает картинки
    // (image_url). Хостед-деплой — 262 144 токена контекста (у весов до 1M).
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    title: "Nemotron 3.5 Super VL",
    short: "Nemotron",
    efforts: ["none", "low", "high"],
    defaultEffort: "high",
    contextWindow: 262144,
  },
];

export const APP_URL = "https://app8872967138.tgcloud.ai/";
export const BOT_COMMANDS = [
  { command: "start", description: "Запуск" },
  { command: "new", description: "Новый диалог" },
  { command: "help", description: "Помощь" },
];
