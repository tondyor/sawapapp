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
}) {
  return callEndpoint(
    "startTurn",
    { text, conversationId, attachments, model, effort },
    { timeoutMs: 6e4 },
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

// Настройки инструментов интернета (меню «+» → MCP). Без аргумента —
// вернуть текущие; с { tools } — сохранить и вернуть актуальные.
export async function fetchUserTools() {
  return callEndpoint("userTools", {});
}

export async function saveUserTools(tools) {
  return callEndpoint("userTools", { tools });
}

// === MCP-сервисы (GitHub, Gmail): статусы и OAuth-подключение ===
// Токены через эти вызовы не ходят — только статусы и метки аккаунтов.
export async function fetchMcpStatus() {
  return callEndpoint("mcpStatus", {});
}

export async function oauthStart(service) {
  return callEndpoint("oauthStart", { service }, { timeoutMs: 45e3 });
}

export async function oauthCallback(payload) {
  return callEndpoint("oauthCallback", { payload }, { timeoutMs: 45e3 });
}

export async function oauthDisconnect(service) {
  return callEndpoint("oauthDisconnect", { service });
}

// Админ: однократная настройка приложения у провайдера — креденшелы
// шифруются и сохраняются в защищённую таблицу app_secrets (Telegram
// Serverless). Секреты наружу не возвращаются.
export async function adminOauthSetup(service, creds) {
  return callEndpoint("adminOauthSetup", { service, ...creds }, { timeoutMs: 45e3 });
}

// Автоматическая настройка GitHub App (Manifest flow): GitHub сам доставляет
// креденшелы кодом; только владелец.
export async function githubManifestConvert(code) {
  return callEndpoint("githubManifestConvert", { code }, { timeoutMs: 45e3 });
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
