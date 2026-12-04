// Хелперы OAuth-инфраструктуры. Прямой провайдерский OAuth (GitHub App /
// Google client с секретами) УДАЛЁН по решению владельца: подключение идёт
// через официальный MCP Authorization flow (см. lib/mcpAuth.js) — клиент
// саморегистрируется, пользователь только подтверждает авторизацию.
// Здесь осталось: адрес Mini App (redirect_uri), адреса MCP-серверов
// (каноничное место для тестов) и username бота для моста (getMe платформы).

export const MINIAPP_URL = "https://app8872967138.tgcloud.ai/";

// Официальные удалённые MCP-серверы (Streamable HTTP + Bearer-токен).
export const MCP_SERVERS = {
  github: "https://api.githubcopilot.com/mcp/",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
};

// Username бота для моста OAuth (публичное значение): getMe с BOT_TOKEN.
export async function fetchBotUsername(deps, botToken) {
  const res = await deps.fetch(`https://api.telegram.org/bot${botToken}/getMe`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  const username = String(j?.result?.username ?? "").trim();
  if (!username) throw new Error("getMe: пустой username");
  return username;
}
