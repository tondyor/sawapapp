import { callEndpoint } from "./tg.js";

export async function fetchHistory(conversationId = null) {
  return callEndpoint("getHistory", { conversationId });
}

export async function startTurn({ text, conversationId, attachments = null }) {
  return callEndpoint(
    "startTurn",
    { text, conversationId, attachments },
    { timeoutMs: 6e4 },
  );
}

export async function regenerateFrom({ conversationId, messageId }) {
  return callEndpoint(
    "regenerate",
    { conversationId, messageId },
    { timeoutMs: 45e3 },
  );
}

export async function sweepTurns() {
  return callEndpoint("sweepTurns", {}, { timeoutMs: 3e4 });
}

export async function stopTurn(turnId) {
  return callEndpoint("stopTurn", { turnId }, { timeoutMs: 3e4 });
}

export async function editMessage({ messageId, content, turnId }) {
  return callEndpoint(
    "editMessage",
    { messageId, content, turnId },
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

export function errorText(err) {
  if (!err) return "Неизвестная ошибка";
  if (err.type === "UNAUTHORIZED")
    return "Сессия истекла — открой приложение из чата с ботом заново";
  if (err.type === "NO_SDK") return err.message;
  if (err.type === "TIMEOUT") return err.message;
  if (err.status === 0)
    return "Соединение с сервером прервалось — попробуй ещё раз.";
  if (err.type && err.type !== "ENDPOINT_ERROR" && !err.message) {
    return "Сервер вернул ошибку без описания — попробуй ещё раз.";
  }
  return err.message || "Ошибка соединения, попробуй ещё раз";
}
