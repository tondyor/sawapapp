// Начало MCP Authorization flow (по официальной спецификации MCP):
// 401-challenge → метаданные → динамическая регистрация клиента →
// authorize URL с PKCE. Пользователь ТОЛЬКО подтверждает авторизацию на
// платформе (GitHub/Google) — как в ChatGPT/Claude; никаких ключей ни у кого.
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull, ensureMcpClient } from "../lib/oauthDeps.js";
import { createPending } from "../lib/oauthStore.js";
import {
  buildAuthorizeUrlMcp,
  pkcePair,
  MINIAPP_URL,
} from "../lib/mcpAuth.js";
import { fetchBotUsername } from "../lib/oauth.js";
import { BOT_TOKEN } from "../lib/secrets.js";

const SERVICES = ["github", "gmail"];

// Username бота для моста OAuth (публичное значение) — getMe платформы.
async function botUsernameOf(deps) {
  try {
    const cached = await deps.dbq.getSetting("BOT_USERNAME");
    if (cached) return cached;
    const username = await fetchBotUsername(deps, BOT_TOKEN);
    await deps.dbq.setSetting("BOT_USERNAME", username);
    return username;
  } catch (_) {
    return "";
  }
}

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const service = String(input?.service ?? "");
  if (!SERVICES.includes(service)) return { error: "bad_service" };
  const deps = await oauthDepsOrNull();
  let ids;
  try {
    ids = await ensureMcpClient(deps, service);
  } catch (e) {
    // AS не дал зарегистрироваться — честно сообщаем, ход не падает.
    return { error: "not_configured" };
  }
  const { verifier, challenge } = pkcePair();
  const { signed } = await createPending(deps, { tgId: userRow.tgId, service, verifier });
  return {
    url: buildAuthorizeUrlMcp(
      { authorization_endpoint: ids.authorizationEndpoint },
      {
        clientId: ids.clientId,
        redirectUri: MINIAPP_URL,
        state: signed,
        challenge,
        scope: ids.scope,
      },
    ),
    botUsername: await botUsernameOf(deps),
  };
}
