// Автоматическая настройка GitHub App (Manifest flow), финал: GitHub сам
// доставляет креденшелы кодом в redirect_url (мост: браузер → t.me →
// Mini App → этот эндпоинт). Только владелец (ADMIN_TG_IDS). Креденшелы
// сохраняются шифротекстом в app_secrets; pem/webhook_secret отбрасываются
// (webhooks и JWT не используются). После этого все пользователи просто
// подтверждают авторизацию на платформе.
import { EndpointError } from "sdk";
import { ensureUser } from "../lib/chat.js";
import { ADMIN_TG_IDS } from "../lib/config.js";
import { oauthDepsOrNull, resetOauthCache } from "../lib/oauthDeps.js";
import { saveAppSecret } from "../lib/secretsStore.js";
import { convertManifest } from "../lib/oauth.js";

export default async function (input, ctx) {
  const uid = ctx.initData.user?.id;
  if (!ADMIN_TG_IDS.includes(uid)) {
    throw new EndpointError("Доступ запрещён", { code: "FORBIDDEN" });
  }
  const code = String(input?.code ?? "").trim();
  if (!code) throw new EndpointError("Нет кода манифеста", { code: "BAD_INPUT" });
  const deps = await oauthDepsOrNull();
  let conv;
  try {
    conv = await convertManifest(deps, code);
  } catch (_) {
    return { error: "convert_failed" };
  }
  if (!conv.clientId || !conv.clientSecret) {
    return { error: "convert_failed" };
  }
  await saveAppSecret(deps, {
    key: "github",
    data: { clientId: conv.clientId, clientSecret: conv.clientSecret, slug: conv.slug },
  });
  resetOauthCache();
  return { ok: true, service: "github", slug: conv.slug };
}
