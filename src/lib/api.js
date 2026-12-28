import { callEndpoint } from "./tg.js";

export async function fetchHistory(conversationId = null) {
  return callEndpoint("getHistory", { conversationId });
}

// Модели и уровни рассуждений для значка «S» (единый список живёт на сервере).
export async function fetchModelOptions() {
  return callEndpoint("modelOptions", {});
}

export async function startTurn({
  text,
  conversationId,
  attachments = null,
  model,
  effort,
  ask = null,
}) {
  return callEndpoint(
    "startTurn",
    { text, conversationId, attachments, model, effort, ...(ask ? { ask } : {}) },
    { timeoutMs: 6e4 },
  );
}

// Ответ на живую карточку ask_user: сервер доставляет его телефону вебхуком.
export async function answerQuestion({ turnId, answers }) {
  return callEndpoint("answerQuestion", { turnId, answers }, { timeoutMs: 3e4 });
}

// Отмена карточки вопросов («Отмена» на карточке): ход останавливается,
// карточка не возвращается до следующего сообщения пользователя.
// Шлём и conversationId (сервер сам найдёт ход) и turnId, если он есть.
export async function dismissAsk({ turnId, conversationId }) {
  return callEndpoint(
    "dismissAsk",
    { turnId, conversationId },
    { timeoutMs: 3e4 },
  );
}

export async function regenerateFrom({ conversationId, messageId, model, effort }) {
  return callEndpoint(
    "regenerate",
    { conversationId, messageId, model, effort },
    { timeoutMs: 45e3 },
  );
}

export async function sweepTurns() {
  return callEndpoint("sweepTurns", {}, { timeoutMs: 45e3 });
}

export async function stopTurn(turnId) {
  return callEndpoint("stopTurn", { turnId }, { timeoutMs: 3e4 });
}

export async function editMessage({ messageId, content, turnId, model, effort }) {
  return callEndpoint(
    "editMessage",
    { messageId, content, turnId, model, effort },
    { timeoutMs: 45e3 },
  );
}

export async function startConversation() {
  return callEndpoint("newConversation");
}

export async function fetchConversations() {
  return callEndpoint("listConversations");
}

export async function deleteConversation(conversationId) {
  return callEndpoint("deleteConversation", { conversationId });
}

// Ручное переименование диалога из шапки чата.
export async function renameConversation(conversationId, title) {
  return callEndpoint("renameConversation", { conversationId, title });
}

// Плагин «Сжать диалог» (меню «+» → Плагины): ручная компактизация истории.
export async function compactConversation(conversationId) {
  return callEndpoint(
    "compactConversation",
    { conversationId },
    { timeoutMs: 3e4 },
  );
}

// Настройки инструментов интернета (меню «+» → MCP). Без аргумента —
// вернуть текущие; с { tools } — сохранить и вернуть актуальные.
export async function fetchUserTools() {
  return callEndpoint("userTools", {});
}

export async function saveUserTools(tools) {
  return callEndpoint("userTools", { tools });
}

// Профиль текущего пользователя: вся строка таблицы users
// (аватар, имя, username, premium, инструменты, даты).
export async function fetchMe() {
  return callEndpoint("me", {});
}

// Скиллы агента: список для меню «+» → Скиллы.
export async function fetchSkills() {
  return callEndpoint("listSkills", {});
}

// Сохранение личных настроек профиля: { chatStyle, customInstructions }
// (можно передать оба поля или только одно). Возвращает сохранённое.
export async function saveUserSettings(patch) {
  return callEndpoint("userSettings", patch);
}

export function errorText(err) {
  if (!err) return "Что-то пошло не так. Попробуйте ещё раз.";
  if (err.type === "UNAUTHORIZED")
    return "Откройте приложение заново из чата с ботом SAWAP.";
  if (err.type === "NO_SDK") return err.message;
  if (err.type === "TIMEOUT") return err.message;
  if (err.status === 0)
    return "Нет связи. Проверьте интернет и попробуйте ещё раз.";
  if (err.type && err.type !== "ENDPOINT_ERROR" && !err.message) {
    return "Что-то пошло не так. Попробуйте ещё раз.";
  }
  return err.message || "Что-то пошло не так. Попробуйте ещё раз.";
}
