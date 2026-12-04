// Логический слой OAuth-хранилища: одноразовые HMAC-state, шифрованные
// токены, авто-refresh перед заданием телефону. Чистый модуль: БД приходит
// инъекцией deps.dbq (адаптер oauthDb.js над sdk drizzle; в тестах — Map-фейк),
// сеть — deps.fetch. Токены открытым текстом существуют только внутри
// функций: в БД — AES-256-GCM шифротексты, в логах их нет, наружу отдаётся
// только access-токен на время хода.

import {
  buildAad,
  deriveKeys,
  encryptField,
  decryptField,
  signState,
  verifyState,
  base64urlEncode,
  base64urlDecode,
} from "./crypto.js";

const STATE_TTL_MS = 10 * 60 * 1000; // одноразовый state живёт 10 минут
const REFRESH_MARGIN_MS = 60 * 1000; // refresh, если токен истекает в течение минуты

function now() {
  return Date.now();
}

function nonce() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// --- Одноразовые состояния OAuth-флоу ---

export async function createPending(deps, { tgId, service, verifier }) {
  const state = nonce();
  const signed = await signState(deps.keys, {
    tg: tgId,
    service,
    nonce: state,
    ts: now(),
  });
  await deps.dbq.insertPending({ state, tgId, service, verifier: verifier ?? "", createdAt: now() });
  return { state, signed };
}

// payload — сырое значение startapp ("cb_" снято на фронте):
// base64url("<signed>|<code>"). Возвращает { tgId, service, code } либо null.
// Проверки: HMAC, TTL, single-use (строка pending удаляется), совпадение
// initData-пользователя с подписанным state. service опционален: если задан —
// обязан совпасть с подписанным; если нет — берётся из подписи.
export async function consumePending(deps, { payload, initDataTgId, service }) {
  let decoded;
  try {
    decoded = base64urlDecode(String(payload ?? ""));
  } catch {
    return null;
  }
  const bar = decoded.indexOf("|");
  if (bar <= 0) return null;
  const signed = decoded.slice(0, bar);
  const code = decoded.slice(bar + 1);
  if (!code) return null;
  const data = await verifyState(deps.keys, signed, STATE_TTL_MS);
  if (!data || typeof data.tg !== "number") return null;
  const svc = service ? service : data.service;
  if (svc !== data.service) return null;
  if (Number(initDataTgId) !== data.tg) return null;
  const row = await deps.dbq.getPending(data.nonce);
  if (!row) return null; // одноразовость: строки нет = state использован/не существует
  if (row.tgId !== data.tg || row.service !== svc) return null;
  if (row.createdAt && now() - row.createdAt > STATE_TTL_MS) {
    await deps.dbq.deletePending(data.nonce);
    return null;
  }
  await deps.dbq.deletePending(data.nonce);
  return { tgId: data.tg, service: svc, code, verifier: row.verifier ?? "" };
}

// --- Шифрованное хранение токенов ---

export async function saveTokens(deps, { tgId, service, bundle, scope, accountLabel }) {
  const enc = {
    access: await encryptField(deps.keys, buildAad(tgId, service, "access"), bundle.accessToken),
    refresh: bundle.refreshToken
      ? await encryptField(deps.keys, buildAad(tgId, service, "refresh"), bundle.refreshToken)
      : null,
  };
  const expiresAt = now() + (Number(bundle.expiresIn) || 0) * 1000;
  await deps.dbq.upsertOauth({
    tgId,
    service,
    enc,
    scope: scope ?? "",
    accountLabel: accountLabel ?? "",
    status: "ok",
    expiresAt,
    updatedAt: now(),
  });
}

export async function loadEntry(deps, { tgId, service }) {
  const row = await deps.dbq.getOauth(tgId, service);
  if (!row) return null;
  return {
    status: row.status ?? "ok",
    accountLabel: row.accountLabel ?? "",
    scope: row.scope ?? "",
    expiresAt: row.expiresAt ?? null,
    enc: row.enc ?? null,
  };
}

export async function deleteEntry(deps, { tgId, service }) {
  await deps.dbq.deleteOauth(tgId, service);
}

// --- Кэш DCR-клиента MCP Authorization (в защищённой таблице app_secrets) ---
// Не секреты, но по решению владельца всё инфраструктурное хранится
// шифротекстом в app_secrets (ключ из BOT_TOKEN). AAD = "mcp:<service>".

export async function saveMcpClientMeta(deps, { service, meta }) {
  const enc = await encryptField(deps.keys, `mcp-client|${service}`, JSON.stringify(meta ?? {}));
  await deps.dbq.upsertAppSecret({ key: `mcp:${service}`, enc, updatedAt: new Date() });
}

export async function loadMcpClientMeta(deps, { service }) {
  try {
    const row = await deps.dbq.getAppSecret(`mcp:${service}`);
    if (!row?.enc) return null;
    const pt = await decryptField(deps.keys, `mcp-client|${service}`, row.enc);
    const data = JSON.parse(pt);
    return data && typeof data === "object" ? data : null;
  } catch (_) {
    return null;
  }
}

// Расшифровка access-токена БЕЗ refresh-логики (статусные проверки,
// отзыв при отключении). Нет записи/ошибка расшифровки → null.
export async function getAccessToken(deps, { tgId, service }) {
  let entry;
  try {
    entry = await loadEntry(deps, { tgId, service });
  } catch (_) {
    return null;
  }
  if (!entry?.enc) return null;
  try {
    const tokens = await decryptTokens(deps, tgId, service, entry.enc);
    return tokens?.accessToken ?? null;
  } catch (_) {
    return null;
  }
}

async function decryptTokens(deps, tgId, service, enc) {
  if (!enc?.access) return null;
  const accessToken = await decryptField(
    deps.keys,
    buildAad(tgId, service, "access"),
    enc.access,
  );
  const refreshToken = enc.refresh
    ? await decryptField(deps.keys, buildAad(tgId, service, "refresh"), enc.refresh)
    : null;
  return { accessToken, refreshToken };
}

async function markNeedsReauth(deps, tgId, service) {
  try {
    const row = await deps.dbq.getOauth(tgId, service);
    if (row) {
      await deps.dbq.upsertOauth({ ...row, status: "needs_reauth", updatedAt: now() });
    }
  } catch (_) {}
}

// Токены для задания телефону: { github?: accessToken, gmail?: accessToken }.
// Подключенный сервис с истекающим access обновляется по refresh-токену;
// invalid_grant → статус needs_reauth, сервис пропускается (ход не падает).
export async function mcpTokensForTask(deps, { tgId }) {
  const out = {};
  for (const service of ["github", "gmail"]) {
    let entry;
    try {
      entry = await loadEntry(deps, { tgId, service });
    } catch (_) {
      continue;
    }
    if (!entry?.enc) continue;
    let tokens;
    try {
      tokens = await decryptTokens(deps, tgId, service, entry.enc);
    } catch (_) {
      // Шифротекст не берётся (например, сменился ключ) — честный needs_reauth.
      await markNeedsReauth(deps, tgId, service);
      continue;
    }
    if (!tokens?.accessToken) continue;
    const exp = Number(entry.expiresAt) || 0;
    if (exp > now() + REFRESH_MARGIN_MS || !tokens.refreshToken) {
      out[service] = tokens.accessToken;
      continue;
    }
    // Access истекает — обновляем по refresh-токену на token_endpoint AS
    // (MCP Authorization: публичный клиент, без client_secret).
    // Ошибка → needs_reauth, сервис пропускается.
    try {
      const ids = deps.clientIds?.[service];
      if (!ids?.clientId || !ids?.tokenEndpoint) {
        out[service] = tokens.accessToken;
        continue;
      }
      const { refreshMcpTokens } = await import("./mcpAuth.js");
      const fresh = await refreshMcpTokens(deps, ids.tokenEndpoint, {
        refreshToken: tokens.refreshToken,
        clientId: ids.clientId,
      });
      await saveTokens(deps, {
        tgId,
        service,
        bundle: {
          accessToken: fresh.accessToken,
          // Google может не вернуть новый refresh: старый остаётся
          refreshToken: fresh.refreshToken ?? tokens.refreshToken,
          expiresIn: fresh.expiresIn,
          scope: fresh.scope || entry.scope,
        },
        scope: fresh.scope || entry.scope,
        accountLabel: entry.accountLabel,
      });
      out[service] = fresh.accessToken;
    } catch (e) {
      if (e?.grantInvalid) {
        await markNeedsReauth(deps, tgId, service);
      } else {
        // Сеть недоступна — отдаём старый access, не ломая ход.
        out[service] = tokens.accessToken;
      }
    }
  }
  return out;
}

export { deriveKeys, base64urlEncode, base64urlDecode };
