// Начало OAuth-флоу: одноразовый HMAC-state → authorize URL провайдера.
// Авторизация открывается в браузере (tg.openLink), редирект приходит на
// адрес Mini App (?code&state), мост перепрыгивает в t.me → Mini App →
// oauthCallback (см. спеку, подход A.4). Username бота берётся из getMe
// платформы (публичное значение) — ввод от владельца не требуется.
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { createPending } from "../lib/oauthStore.js";
import { buildAuthorizeUrl, fetchBotUsername, MINIAPP_URL } from "../lib/oauth.js";
import { BOT_TOKEN } from "../lib/secrets.js";

const SERVICES = ["github", "gmail"];

// Username кэшируется в settings (не секрет): изолят перезапускается —
// кэш экономит getMe, но при пустом значении просто получаем заново.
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
  if (!deps?.clientIds?.[service]) return { error: "not_configured" };
  const { signed } = await createPending(deps, { tgId: userRow.tgId, service });
  const ids = deps.clientIds[service];
  const botUsername = await botUsernameOf(deps);
  return {
    url: buildAuthorizeUrl(service, {
      clientId: ids.clientId,
      redirectUri: MINIAPP_URL,
      state: signed,
    }),
    botUsername,
  };
}
