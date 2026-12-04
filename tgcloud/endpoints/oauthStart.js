// Начало OAuth-флоу: одноразовый HMAC-state → authorize URL провайдера.
// Авторизация открывается в браузере (tg.openLink), редирект приходит на
// адрес Mini App (?code&state), мост перепрыгивает в t.me → Mini App →
// oauthCallback (см. спеку, подход A.4).
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { createPending } from "../lib/oauthStore.js";
import { buildAuthorizeUrl, MINIAPP_URL } from "../lib/oauth.js";

const SERVICES = ["github", "gmail"];

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const service = String(input?.service ?? "");
  if (!SERVICES.includes(service)) return { error: "bad_service" };
  const deps = await oauthDepsOrNull();
  if (!deps?.clientIds?.[service]) return { error: "not_configured" };
  const { signed } = await createPending(deps, { tgId: userRow.tgId, service });
  const ids = deps.clientIds[service];
  return {
    url: buildAuthorizeUrl(service, {
      clientId: ids.clientId,
      clientSecret: undefined,
      redirectUri: MINIAPP_URL,
      state: signed,
    }),
  };
}
