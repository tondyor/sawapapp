import { table, integer, text, boolean, json, index, uniqueIndex, check, sql } from "sdk/db";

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
    // Личные настройки (шторка профиля): стиль общения — РОВНО одно из
    // CHAT_STYLES ('friendly' | 'pragmatic' | 'work'); постороннее значение
    // не сохраняется (whitelist в эндпоинтах). null = не выбран.
    chatStyle: text("chat_style"),
    // Свободный текст «Пользовательские инструкции» (до 2000 символов).
    customInstructions: text("custom_instructions"),
    // Профиль: город проживания и возраст (шторка профиля).
    city: text("city"),
    age: integer("age"),
    // Общий портрет пользователя: привычки, предпочтения, манера общения,
    // темы, заметки. Пишет фоновый таск digestProfile, хранится одним текстом.
    portrait: text("portrait"),
    portraitVersion: integer("portrait_version").notNull().default(0),
    portraitSnapshot: text("portrait_snapshot"),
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
    creationRequestId: text("creation_request_id"),
    // Версия меняется при каждом изменении истории; удаляемый диалог
    // помечается до физического удаления всех дочерних записей.
    historyVersion: integer("history_version").notNull().default(0),
    deletingAt: integer("deleting_at", { mode: "timestamp_ms" }),
    checkpoint: text("checkpoint"),
    checkpointAttempt: text("checkpoint_attempt"),
    // Курсор компактизации: id последнего сообщения, покрытого checkpoint.
    // Сжатие инкрементальное — следующий проход берёт сообщения после него.
    checkpointUpto: integer("checkpoint_upto"),
    // Событие ручной компактизации (плагин «Сжать диалог»): записывается
    // при запуске сжатия — { before, upto, at, manual }. Статус (готово /
    // не удалось) вычисляется при чтении по checkpointUpto и возрасту.
    compaction: json("compaction"),
    // Короткое резюме всего чата (память о переписке). Пишет фоновый таск
    // digestChats один раз для чатов без резюме; вход для портрета.
    summary: text("summary"),
    summaryAttempt: text("summary_attempt"),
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
    creationRequest: uniqueIndex("uidx_conversations_creation_request").on(t.tgId, t.creationRequestId),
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
    // Идемпотентный якорь финала новой очереди; старые сообщения имеют null.
    jobId: text("job_id"),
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
    jobIdx: uniqueIndex("uidx_messages_job_role").on(t.jobId, t.role),
  }),
);

// message_files — вложения сообщений: единственное место, где хранятся
// файлы. CHECK в самой БД пропускает только изображения и pdf/docx/xlsx/
// csv/txt/md и ограничивает размер base64-данных. Удаляются вместе
// с сообщениями (deleteMessagesAfter / удаление диалога).
export const messageFiles = table(
  "message_files",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    messageId: integer("message_id").notNull(),
    tgId: integer("tg_id").notNull(),
    idx: integer("idx").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").default(0),
    text: text("text"),
    dataUrl: text("data_url"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(unixepoch() * 1000)`,
    ),
  },
  (t) => ({
    msgIdx: index("idx_message_files_msg").on(t.messageId, t.idx),
    tgIdx: index("idx_message_files_tg").on(t.tgId, t.id),
    format: check(
      "chk_message_files_format",
      sql`(kind = 'image' and mime like 'image/%' and data_url is not null) or (kind = 'file' and (lower(name) like '%.pdf' or lower(name) like '%.docx' or lower(name) like '%.xlsx' or lower(name) like '%.csv' or lower(name) like '%.txt' or lower(name) like '%.md'))`,
    ),
    dataLen: check(
      "chk_message_files_data",
      sql`(data_url is null or length(data_url) <= 8400000) and (text is null or length(text) <= 200000)`,
    ),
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

// Новая очередь изолирована от старых turns до переключения потребителей.
// Частичный индекс защищает занятый диалог даже при параллельном создании.
export const jobs = table("jobs", {
  jobId: text("job_id").primaryKey(),
  tgId: integer("tg_id").notNull(),
  conversationId: integer("conversation_id").notNull(),
  requestId: text("request_id").notNull(),
  turnId: text("turn_id").notNull(),
  draftId: integer("draft_id").notNull(),
  inputMessageId: integer("input_message_id"),
  historyVersion: integer("history_version"),
  requestSnapshot: json("request_snapshot").notNull(),
  inputSnapshot: json("input_snapshot"),
  reservedBytes: integer("reserved_bytes").notNull().default(0),
  finalReserveBytes: integer("final_reserve_bytes").notNull().default(0),
  ownerByteLimit: integer("owner_byte_limit").notNull().default(0),
  globalByteLimit: integer("global_byte_limit").notNull().default(0),
  answerMessageId: integer("answer_message_id"),
  status: text("status").notNull().default("preparing"),
  stopRequested: integer("stop_requested").notNull().default(0),
  attemptId: text("attempt_id"),
  eventSeq: integer("event_seq").notNull().default(0),
  answerText: text("answer_text"),
  result: json("result"),
  question: json("question"),
  error: text("error"),
  leaseUntil: integer("lease_until", { mode: "timestamp_ms" }),
  availableAt: integer("available_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(sql`(unixepoch() * 1000)`),
}, (t) => ({
  ownerRequest: uniqueIndex("uidx_jobs_owner_request").on(t.tgId, t.requestId),
  turnJob: uniqueIndex("uidx_jobs_turn").on(t.turnId),
  activeConversation: uniqueIndex("uidx_jobs_active_conversation")
    .on(t.tgId, t.conversationId)
    .where(sql`status in ('preparing', 'queued', 'dispatching', 'running', 'waiting_question', 'result_ready', 'finalizing')`),
  activeDraft: uniqueIndex("uidx_jobs_active_draft").on(t.tgId, t.draftId)
    .where(sql`status in ('preparing', 'queued', 'dispatching', 'running', 'waiting_question', 'result_ready', 'finalizing')`),
  answerMessage: uniqueIndex("uidx_jobs_answer_message").on(t.tgId, t.conversationId, t.answerMessageId),
  currentAttempt: uniqueIndex("uidx_jobs_current_attempt").on(t.attemptId),
  queued: index("idx_jobs_status_available").on(t.status, t.availableAt, t.createdAt),
}));

export const jobAttempts = table("job_attempts", {
  attemptId: text("attempt_id").primaryKey(),
  // После удаления чата эти поля очищаются; attempt_id остаётся занятым.
  jobId: text("job_id"),
  tgId: integer("tg_id"),
  conversationId: integer("conversation_id"),
  state: text("state").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(sql`(unixepoch() * 1000)`),
}, (t) => ({ jobAttempt: index("idx_job_attempts_job").on(t.tgId, t.conversationId, t.jobId) }));

// Доставка отделена от сохранения ответа: неуспешная отправка не меняет job.
export const jobDeliveries = table("job_deliveries", {
  deliveryId: text("delivery_id").primaryKey(),
  jobId: text("job_id").notNull(),
  tgId: integer("tg_id").notNull(),
  conversationId: integer("conversation_id").notNull(),
  draftId: integer("draft_id").notNull(),
  state: text("state").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  sentMessageId: integer("sent_message_id"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(sql`(unixepoch() * 1000)`),
}, (t) => ({ jobDelivery: uniqueIndex("uidx_job_delivery").on(t.jobId) }));

// settings — не-секретные настройки (DEFAULT_MODEL, PHONE_RELAY_URL,
// RELAY_LAST_SEEN). Секреты в settings не хранятся и не принимаются.
export const settings = table("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).default(
    sql`(unixepoch())`,
  ),
});

// skills — скиллы агента, которые используются в Mini App.
export const skills = table(
  "skills",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    enabled: boolean("enabled").default(true),
    version: integer("version").default(1),
    createdAt: integer("created_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
    updatedAt: integer("updated_at", { mode: "timestamp" }).default(
      sql`(unixepoch())`,
    ),
  },
  (t) => ({
    slugIdx: index("idx_skills_slug").on(t.slug),
    enabledIdx: index("idx_skills_enabled").on(t.enabled),
  }),
);
