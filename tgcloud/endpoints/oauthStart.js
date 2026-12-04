// Начало OAuth-флоу: одноразовый HMAC-state → authorize URL провайдера.
// Приложение зарегистрировано владельцем ОДИН РАЗ (adminOauthSetup,
// шифротекст в app_secrets); ПОЛЬЗОВАТЕЛИ только подтверждают авторизацию
// на платформе (как в ChatGPT/Claude, где у разработчика свой клиент).
import { ensureUser } from "../lib/chat.js";
import { oauthDepsOrNull } from "../lib/oauthDeps.js";
import { createPending } from "../lib/oauthStore.js";
import {
  buildAuthorizeUrl,
  buildGithubSetupUrl,
  fetchBotUsername,
  MINIAPP_URL,
} from "../lib/oauth.js";
import { ADMIN_TG_IDS } from "../lib/config.js";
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
  const ids = deps.clientIds?.[service];
  if (!ids) {
    // Приложение ещё не зарегистрировано. Для владельца — автоматический
    // Manifest flow: клик → GitHub показывает готовую форму → подтверждение →
    // GitHub сам доставляет креденшелы (никто ничего не вводит руками).
    if (service === "github" && ADMIN_TG_IDS.includes(ctx.initData.user?.id)) {
      return {
        setupUrl: buildGithubSetupUrl({
          redirectUrl: `${MINIAPP_URL}?ghsetup=1`,
          callbackUrl: MINIAPP_URL,
        }),
        botUsername: await botUsernameOf(deps),
      };
    }
    return { error: "not_configured", needSetup: true };
  }
  const { signed } = await createPending(deps, { tgId: userRow.tgId, service });
  return {
    url: buildAuthorizeUrl(service, {
      clientId: ids.clientId,
      redirectUri: MINIAPP_URL,
      state: signed,
    }),
    botUsername: await botUsernameOf(deps),
  };
}
