// Финал OAuth-флоу: валидация одноразового state (HMAC, TTL 10 мин,
// single-use, совпадение initData-пользователя), обмен кода на токены,
// шифрование и запись. initData обязателен (эндпоинт вызывается из Mini App
// после моста t.me → startapp).
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { consumePending, saveTokens } from "../lib/oauthStore.js";
import { exchangeCode, fetchAccountLabel, MINIAPP_URL } from "../lib/oauth.js";

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const deps = await oauthDepsOrNull();
  if (!deps) return { error: "not_configured" };
  const payload = String(input?.payload ?? "");
  const res = await consumePending(deps, { payload, initDataTgId: userRow.tgId });
  if (!res) return { error: "invalid_state" };
  const { tgId, service, code } = res;
  const ids = deps.clientIds?.[service];
  if (!ids) return { error: "not_configured" };
  try {
    const bundle = await exchangeCode(deps, service, {
      code,
      clientId: ids.clientId,
      clientSecret: ids.clientSecret,
      redirectUri: MINIAPP_URL,
    });
    let accountLabel = "";
    try {
      accountLabel = await fetchAccountLabel(deps, service, bundle.accessToken);
    } catch (_) {
      // Метка аккаунта — не критично: соединение всё равно сохраняем.
    }
    await saveTokens(deps, {
      tgId,
      service,
      bundle,
      scope: bundle.scope,
      accountLabel,
    });
    return { ok: true, service, accountLabel };
  } catch (_) {
    return { error: "exchange_failed" };
  }
}
