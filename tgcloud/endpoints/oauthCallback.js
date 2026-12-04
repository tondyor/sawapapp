// Финал MCP Authorization flow: валидация одноразового state (HMAC, TTL,
// single-use, совпадение initData-пользователя), обмен кода на токены
// c PKCE-verifier'ом на token_endpoint authorization server'а, шифрование
// и запись. initData обязателен (эндпоинт вызывается из Mini App после моста).
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { consumePending, saveTokens } from "../lib/oauthStore.js";
import { exchangeCodeMcp, MINIAPP_URL } from "../lib/mcpAuth.js";

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const deps = await oauthDepsOrNull();
  const payload = String(input?.payload ?? "");
  const res = await consumePending(deps, { payload, initDataTgId: userRow.tgId });
  if (!res) return { error: "invalid_state" };
  const { tgId, service, code, verifier } = res;
  const ids = deps.clientIds?.[service];
  if (!ids?.tokenEndpoint) return { error: "not_configured" };
  try {
    const bundle = await exchangeCodeMcp(deps, ids.tokenEndpoint, {
      code,
      clientId: ids.clientId,
      redirectUri: MINIAPP_URL,
      verifier,
    });
    // Метка аккаунта: MCP-токен не даёт прямого доступа к /user API —
    // UI показывает «Подключено» (решение: без лишних скоупов).
    await saveTokens(deps, {
      tgId,
      service,
      bundle,
      scope: bundle.scope,
      accountLabel: "",
    });
    return { ok: true, service, accountLabel: "" };
  } catch (_) {
    return { error: "exchange_failed" };
  }
}
