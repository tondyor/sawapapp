// MCP Authorization flow по официальной спецификации MCP (OAuth 2.1):
// 401-challenge → oauth-protected-resource → oauth-authorization-server →
// Dynamic Client Registration (публичный клиент, PKCE S256, без секретов) →
// authorize → exchange → refresh → revoke.
// Решение владельца: пользователь ТОЛЬКО подтверждает авторизацию на
// платформе (как в ChatGPT/Claude); ни владелец, ни пользователь никаких
// ключей не вводит. Вся сеть через deps.fetch — модуль тестируется в Node.
// Токены через этот модуль в логи не пишутся; ошибки HTTP — без тела ответа.

export const MINIAPP_URL = "https://app8872967138.tgcloud.ai/";

// Официальные удалённые MCP-серверы (Streamable HTTP + Bearer-токен).
export const MCP_SERVERS = {
  github: "https://api.githubcopilot.com/mcp/",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
};

function json(res) {
  return res.json();
}

function parseWwwAuthenticate(header) {
  // Bearer resource_metadata="https://..." (MCP auth spec)
  const m = String(header ?? "").match(/resource_metadata\s*=\s*"([^"]+)"/i);
  return m ? m[1] : "";
}

// Well-known варианты RFC 9728 §3.1: с путём и без.
function wellKnownCandidates(mcpUrl) {
  const u = new URL(mcpUrl);
  const path = u.pathname.replace(/\/+$/, "");
  const out = [];
  if (path && path !== "/") {
    out.push(`${u.origin}/.well-known/oauth-protected-resource${path}`);
  }
  out.push(`${u.origin}/.well-known/oauth-protected-resource`);
  return out;
}

// Well-known для authorization server (RFC 8414 §3.1: вставка пути после origin).
function asWellKnownCandidates(asUrl) {
  const u = new URL(asUrl);
  const path = u.pathname.replace(/\/+$/, "");
  const out = [];
  if (path && path !== "/") {
    out.push(`${u.origin}/.well-known/oauth-authorization-server${path}`);
  }
  out.push(`${u.origin}/.well-known/oauth-authorization-server`);
  return out;
}

async function fetchFirstJson(deps, urls) {
  for (const url of urls) {
    try {
      const res = await deps.fetch(url, { headers: { Accept: "application/json" } });
      if (res.ok) return await json(res);
    } catch (_) {}
  }
  throw new Error("auth metadata not found");
}

// Проба MCP-сервера + раскрытие цепочки авторизации.
// → { resourceUrl, resourceMeta, asUrl, asMeta, scopesSupported }
export async function discoverAuth(deps, mcpUrl) {
  // 1. Неаутентифицированный JSON-RPC initialize: ждём 401-challenge.
  let resourceMetaUrl = "";
  try {
    const probe = await deps.fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "sawap", version: "1" },
        },
      }),
    });
    if (probe.status === 401) {
      resourceMetaUrl = parseWwwAuthenticate(probe.headers.get("www-authenticate"));
    }
  } catch (_) {}
  // 2. Resource metadata: из challenge или well-known fallback.
  const candidates = resourceMetaUrl
    ? [resourceMetaUrl, ...wellKnownCandidates(mcpUrl)]
    : wellKnownCandidates(mcpUrl);
  const resourceMeta = await fetchFirstJson(deps, candidates);
  const asUrl = String(
    (Array.isArray(resourceMeta?.authorization_servers) &&
      resourceMeta.authorization_servers[0]) ||
      "",
  );
  if (!asUrl) throw new Error("no authorization_servers in resource metadata");
  // 3. AS metadata (RFC 8414).
  const asMeta = await fetchFirstJson(deps, asWellKnownCandidates(asUrl));
  if (!asMeta?.authorization_endpoint || !asMeta?.token_endpoint) {
    throw new Error("as metadata incomplete");
  }
  const scopesSupported = Array.isArray(resourceMeta?.scopes_supported)
    ? resourceMeta.scopes_supported
    : Array.isArray(asMeta?.scopes_supported)
      ? asMeta.scopes_supported
      : [];
  return {
    resourceUrl: resourceMetaUrl || candidates[0],
    resourceMeta,
    asUrl,
    asMeta,
    scopesSupported: scopesSupported.map(String),
  };
}

// Динамическая регистрация клиента (RFC 7591): публичный клиент, PKCE,
// authorization_code + refresh_token. Секрет не требуется (auth method none).
export async function registerClient(deps, asMeta, { redirectUri, clientName, scope }) {
  if (!asMeta?.registration_endpoint) {
    const e = new Error("dcr_unsupported: AS без registration_endpoint");
    e.code = "dcr_unsupported";
    throw e;
  }
  const res = await deps.fetch(asMeta.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(scope ? { scope } : {}),
    }),
  });
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`);
    e.code = "dcr_failed";
    throw e;
  }
  const j = await json(res);
  if (!j?.client_id) {
    const e = new Error("dcr_failed: нет client_id");
    e.code = "dcr_failed";
    throw e;
  }
  return {
    clientId: String(j.client_id),
    clientSecret: j.client_secret ? String(j.client_secret) : "",
    scope: String(j.scope ?? scope ?? ""),
  };
}

// PKCE S256 (RFC 7636): verifier 64+ символов base64url, challenge = SHA-256.
export function pkcePair() {
  const bytes = new Uint8Array(48);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  // base64url из байтов (без btoa — живёт и в Node, и в изоляте)
  const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let bits = 0;
  let acc = 0;
  let verifier = "";
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      verifier += B64URL[(acc >> bits) & 63];
    }
  }
  const challenge = base64urlOfBytes(sha256Bytes(new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

// SHA-256 + base64url байтов (pure JS внутри crypto.js — импорт заимствуем
// у него, чтобы не дублировать примитивы).
import { sha256Bytes } from "./crypto.js";
function base64urlOfBytes(bytes) {
  const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let bits = 0;
  let acc = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += B64URL[(acc >> bits) & 63];
    }
  }
  if (bits > 0) out += B64URL[(acc << (6 - bits)) & 63];
  return out;
}

export function buildAuthorizeUrlMcp(asMeta, { clientId, redirectUri, state, challenge, scope }) {
  const u = new URL(asMeta.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (scope) u.searchParams.set("scope", scope);
  return u.toString();
}

async function postTokenForm(deps, tokenEndpoint, params) {
  const res = await deps.fetch(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`);
    e.grantInvalid = false;
    try {
      const j = await res.json();
      e.grantInvalid = j?.error === "invalid_grant";
    } catch (_) {}
    throw e;
  }
  return res.json();
}

export async function exchangeCodeMcp(deps, tokenEndpoint, { code, clientId, redirectUri, verifier }) {
  const j = await postTokenForm(deps, tokenEndpoint, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });
  if (!j?.access_token) throw new Error("HTTP 400");
  return {
    accessToken: String(j.access_token),
    refreshToken: j.refresh_token ? String(j.refresh_token) : null,
    expiresIn: Number(j.expires_in) || 3600,
    scope: typeof j.scope === "string" ? j.scope : "",
  };
}

export async function refreshMcpTokens(deps, tokenEndpoint, { refreshToken, clientId }) {
  const j = await postTokenForm(deps, tokenEndpoint, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (!j?.access_token) throw new Error("HTTP 400");
  return {
    accessToken: String(j.access_token),
    refreshToken: j.refresh_token ? String(j.refresh_token) : null,
    expiresIn: Number(j.expires_in) || 3600,
    scope: typeof j.scope === "string" ? j.scope : "",
  };
}

// Отзыв — best-effort (RFC 7009), только если AS его объявил.
export async function revokeMcpToken(deps, revocationEndpoint, { token, clientId }) {
  if (!revocationEndpoint) return;
  try {
    await deps.fetch(revocationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, client_id: clientId }).toString(),
    });
  } catch (_) {}
}
