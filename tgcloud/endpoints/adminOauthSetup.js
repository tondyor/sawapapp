// Админ-эндпоинт: владелец ОДИН РАЗ регистрирует приложение у провайдера
// (github.com/settings/apps + Google Cloud console) и вводит креденшелы
// ПРЯМО В ПРИЛОЖЕНИИ. Решение владельца: ключи хранятся ТОЛЬКО в защищённой
// таблице app_secrets в Telegram Serverless, шифруются AES-256-GCM ключом
// из BOT_TOKEN и наружу не возвращаются никогда (только «сохранено»).
// После однократной настройки все пользователи просто подтверждают
// авторизацию на платформе — как в ChatGPT/Claude.
import { EndpointError } from "sdk";
import { ensureUser } from "../lib/chat.js";
import { ADMIN_TG_IDS } from "../lib/config.js";
import { oauthDepsOrNull, resetOauthCache } from "../lib/oauthDeps.js";
import { saveAppSecret, deleteAppSecret } from "../lib/secretsStore.js";

const SERVICES = ["github", "gmail"];

export default async function (input, ctx) {
  const uid = ctx.initData.user?.id;
  if (!ADMIN_TG_IDS.includes(uid)) {
    throw new EndpointError("Доступ запрещён", { code: "FORBIDDEN" });
  }
  const service = String(input?.service ?? "");
  if (!SERVICES.includes(service)) {
    throw new EndpointError("Неизвестный сервис", { code: "BAD_SERVICE" });
  }
  const deps = await oauthDepsOrNull();
  if (input?.remove === true) {
    await deleteAppSecret(deps, { key: service });
    resetOauthCache();
    return { ok: true, removed: true };
  }
  const clientId = String(input?.clientId ?? "").trim();
  const clientSecret = String(input?.clientSecret ?? "").trim();
  const slug = String(input?.slug ?? "").trim();
  if (!clientId || !clientSecret) {
    throw new EndpointError("Нужны Client ID и Client Secret", { code: "BAD_INPUT" });
  }
  const data = { clientId, clientSecret };
  if (service === "github" && slug) data.slug = slug;
  await saveAppSecret(deps, { key: service, data });
  resetOauthCache(); // следующий вызов перечитает таблицу
  return { ok: true, service };
}
