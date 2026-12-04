// Сборка deps для oauthStore. Решение владельца: никаких вводимых ключей —
// MCP Authorization flow по спецификации: клиент САМОРЕГИСТРИРУЕТСЯ (DCR,
// публичный клиент, PKCE) на authorization server'е сервисов; зарегистрированный
// client_id и endpoints кэшируются в защищённой таблице app_secrets
// (шифротекстом, ключ из BOT_TOKEN). Токены пользователей — в user_oauth.

import { BOT_TOKEN } from "./secrets.js";
import { deriveMasterKey, deriveKeysRaw } from "./crypto.js";
import { oauthDbq } from "./oauthDb.js";
import { secretsKeys, loadAppSecret, saveAppSecret } from "./secretsStore.js";
import { discoverAuth, registerClient, MINIAPP_URL, MCP_SERVERS } from "./mcpAuth.js";

let cachedDeps = null;

async function buildDeps() {
  const dbq = oauthDbq();
  const keys = await secretsKeys(BOT_TOKEN);
  // Зарегистрированные DCR-клиенты (mcp:<service> в app_secrets).
  const github = await loadAppSecret({ dbq, keys }, { key: "mcp:github" });
  const gmail = await loadAppSecret({ dbq, keys }, { key: "mcp:gmail" });
  const clientIds = {};
  if (github?.clientId && github?.tokenEndpoint) clientIds.github = github;
  if (gmail?.clientId && gmail?.tokenEndpoint) clientIds.gmail = gmail;
  return { dbq, fetch: globalThis.fetch, keys, clientIds };
}

// Всегда возвращает deps (регистрация DCR-клиента наполняет clientIds по
// ходу); конфигурация проверяется по наличию clientIds[service].
export async function oauthDepsOrNull() {
  if (!cachedDeps) cachedDeps = await buildDeps();
  return cachedDeps;
}

// Проверка конфигурации без возврата секретов (для mcpStatus).
export async function oauthServicesConfigured() {
  const deps = await oauthDepsOrNull();
  return Object.keys(deps.clientIds).length > 0;
}

// MCP Authorization: раскрыть метаданные и саморегистрировать клиента
// (один раз на сервис; повторные вызовы — из кэша app_secrets).
export async function ensureMcpClient(deps, service) {
  const cached = deps.clientIds?.[service];
  if (cached?.clientId) return cached;
  const discovery = await discoverAuth(deps, MCP_SERVERS[service]);
  const scope = discovery.scopesSupported.join(" ");
  const reg = await registerClient(deps, discovery.asMeta, {
    redirectUri: MINIAPP_URL,
    clientName: "SAWAP",
    scope,
  });
  const meta = {
    clientId: reg.clientId,
    authorizationEndpoint: discovery.asMeta.authorization_endpoint,
    tokenEndpoint: discovery.asMeta.token_endpoint,
    revocationEndpoint: discovery.asMeta.revocation_endpoint ?? "",
    scope: reg.scope || scope,
  };
  await saveAppSecret(deps, { key: `mcp:${service}`, data: meta });
  deps.clientIds[service] = meta;
  return meta;
}

// Сброс кэша (после записи нового клиента другим путём).
export function resetOauthCache() {
  cachedDeps = null;
  cachedConfigured = null;
}
