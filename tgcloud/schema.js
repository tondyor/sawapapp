import { table, integer, text, boolean, json, index, unique, sql } from "sdk/db";

// users — данные пользователя, полученные из initData при открытии Mini App
// (по строке на пользователя, создаётся/обновляется при каждом открытии).
export const users = table(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tgId: integer("tg_id").unique(),
    name: text("name"),
    lastName: text("last_name"),
    username: text("username"),
    languageCode: text("language_code"),
    photoUrl: text("photo_url"),
    isPremium: boolean("is_premium"),
    // Настройки инструментов интернета (Mini App, меню «+» → MCP):
    // { web_search: boolean, open_url: boolean }; null = оба включены.
    tools: json("tools"),
    agentId: text("agent_id")
      .default("chat")
      .deprecated("режимы агентов удалены — остался один общий диалог"),
    createdAt: integer("created_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
  },
  (t) => ({ lastSeenIdx: index("idx_users_last_seen").on(t.lastSeenAt) }),
);

// conversations — чаты пользователя; владелец определяется tg_id.
export const conversations = table(
  "conversations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull(),
    tgId: integer("tg_id").notNull(),
    title: text("title"),
    checkpoint: text("checkpoint"),
    agentId: text("agent_id").deprecated("режимы агентов удалены"),
    reasoning: text("reasoning")
      .default("fast")
      .deprecated("уровни рассуждений удалены из продукта"),
    createdAt: integer("created_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
  },
  (t) => ({
    userConvIdx: index("idx_conversations_tg_agent").on(
      t.tgId,
      t.updatedAt,
    ),
  }),
);

// messages — ЕДИНАЯ общая таблица всех сообщений всех пользователей.
// Принадлежность определяется ключевыми полями tg_id (пользователь) и
// conversation_id (чат); каждое чтение фильтруется по tg_id из initData,
// поэтому доступ к чужим перепискам на этом уровне запрещён.
export const messages = table(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tgId: integer("tg_id").notNull().default(0),
    conversationId: integer("conversation_id").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    meta: json("meta"),
    agentId: text("agent_id").deprecated("режимы агентов удалены"),
    attachments: json("attachments").deprecated(
      "вложения и зрение удалены — обычный текстовый диалог",
    ),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(unixepoch() * 1000)`,
    ),
  },
  (t) => ({
    convIdx: index("idx_messages_conv").on(t.conversationId, t.id),
    tgIdx: index("idx_messages_tg").on(t.tgId, t.id),
  }),
);

// turns — незавершённые генерации (обычный диалог: вопрос → стрим → ответ).
export const turns = table(
  "turns",
  {
    turnId: text("turn_id").primaryKey(),
    conversationId: integer("conversation_id").notNull(),
    tgId: integer("tg_id").notNull(),
    status: text("status").notNull().default("planning"),
    question: text("question").notNull(),
    answerText: text("answer_text"),
    answerDone: integer("answer_done", { mode: "boolean" }),
    answerMessageId: integer("answer_message_id"),
    llmPending: text("llm_pending"),
    llmCtx: json("llm_ctx"),
    llmSentAt: integer("llm_sent_at", { mode: "timestamp_ms" }),
    error: text("error"),
    agentId: text("agent_id").deprecated("режимы агентов удалены"),
    plan: json("plan").deprecated("планировщик удалён — обычный диалог"),
    currentStep: integer("current_step").deprecated("планировщик удалён"),
    findings: json("findings").deprecated("шаги и исполнители удалены"),
    reasoning: text("reasoning").deprecated("уровни рассуждений удалены"),
    reasoningLevel: text("reasoning_level")
      .default("fast")
      .deprecated("уровни рассуждений удалены"),
    stepText: text("step_text").deprecated("шаги удалены — только answerText"),
    stepDone: integer("step_done", { mode: "boolean" }).deprecated(
      "шаги удалены",
    ),
    stepAttempts: integer("step_attempts").deprecated(
      "попытки считаются в llmCtx.resent",
    ),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(unixepoch() * 1000)`,
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(unixepoch() * 1000)`,
    ),
  },
  (t) => ({
    convIdx: index("idx_turns_conv").on(t.conversationId, t.createdAt),
    statusIdx: index("idx_turns_status").on(t.tgId, t.status),
  }),
);

// settings — не-секретные настройки (DEFAULT_MODEL, PHONE_RELAY_URL,
// RELAY_LAST_SEEN). Секреты в settings не хранятся и не принимаются.
export const settings = table("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).default(
    sql`(unixepoch())`,
  ),
});

// user_oauth — шифрованные токены OAuth-сервисов (GitHub, Gmail). Открытым
// текстом токены нигде не хранятся: в enc лежат AES-256-GCM шифротексты
// access/refresh с IV (ключ OAUTH_ENC_KEY из .env, AAD = tg|service|field).
// account_label — НЕ секрет (логин/почта для отображения в UI).
export const userOauth = table(
  "user_oauth",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tgId: integer("tg_id").notNull(),
    service: text("service").notNull(), // 'github' | 'gmail'
    enc: json("enc"), // { access: {iv,ct}, refresh: {iv,ct} }
    scope: text("scope"),
    accountLabel: text("account_label"),
    status: text("status").default("ok"), // 'ok' | 'needs_reauth'
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
  },
  (t) => ({
    userSvcUq: unique("uq_user_oauth_tg_service").on(t.tgId, t.service),
  }),
);

// oauth_pending — одноразовые состояния OAuth-флоу: HMAC-подписанный state
// живёт 10 минут, сгорает после использования (строка удаляется).
// verifier — PKCE-verifier (RFC 7636): живёт столько же, сгорает с state.
export const oauthPending = table("oauth_pending", {
  state: text("state").primaryKey(),
  tgId: integer("tg_id").notNull(),
  service: text("service").notNull(),
  verifier: text("verifier"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(unixepoch() * 1000)`,
  ),
});

// app_secrets — ЗАЩИЩЁННАЯ таблица секретов приложения (решение владельца:
// все ключи хранятся ТОЛЬКО здесь, в Telegram Serverless; ничего в .env
// сверх уже существующего BOT_TOKEN). OAuth-креденшелы сервисов вводит
// владелец в админ-панели Mini App; в таблице лежат AES-256-GCM шифротексты
// (ключ выводится из BOT_TOKEN, AAD = имя секрета). Наружу не отдаются
// никогда — только факты «настроено/не настроено».
export const appSecrets = table("app_secrets", {
  key: text("key").primaryKey(), // 'github' | 'gmail'
  enc: json("enc"), // { iv, ct } — шифротекст JSON {clientId, clientSecret, slug}
  updatedAt: integer("updated_at", { mode: "timestamp" }).default(
    sql`(unixepoch())`,
  ),
});
