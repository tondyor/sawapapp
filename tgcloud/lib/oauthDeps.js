// Сборка deps для oauthStore. Решение владельца: ВСЕ ключи OAuth хранятся
// ТОЛЬКО в защищённой таблице app_secrets (Telegram Serverless), вводятся
// владельцем в админ-панели Mini App; в .env ничего нового нет — мастер-ключ
// шифрования таблицы выводится из уже существующего BOT_TOKEN (secrets.js).
// Секреты наружу не отдаются никогда — только факты «настроено/не настроено».

import { BOT_TOKEN } from "./secrets.js";
import { deriveMasterKey, deriveKeysRaw } from "./crypto.js";
import { oauthDbq } from "./oauthDb.js";
import { secretsKeys, loadAppSecret } from "./secretsStore.js";

let cachedDeps = null;
let cachedConfigured = null;

// Одноразовая сборка: мастер-ключ из BOT_TOKEN + креденшелы из таблицы.
async function buildDeps() {
  const dbq = oauthDbq();
  const keys = await secretsKeys(BOT_TOKEN);
  const github = await loadAppSecret({ dbq, keys }, { key: "github" });
  const gmail = await loadAppSecret({ dbq, keys }, { key: "gmail" });
  const clientIds = {};
  if (github?.clientId && github?.clientSecret) {
    clientIds.github = {
      clientId: github.clientId,
      clientSecret: github.clientSecret,
      slug: String(github.slug ?? ""),
    };
  }
  if (gmail?.clientId && gmail?.clientSecret) {
    clientIds.gmail = {
      clientId: gmail.clientId,
      clientSecret: gmail.clientSecret,
    };
  }
  return { dbq, fetch: globalThis.fetch, keys, clientIds };
}

export async function oauthDepsOrNull() {
  if (cachedConfigured === null) {
    cachedDeps = await buildDeps();
    cachedConfigured = Object.keys(cachedDeps.clientIds).length > 0;
  }
  return cachedConfigured ? cachedDeps : null;
}

// Проверка конфигурации без возврата секретов (для mcpStatus/admin UI).
export async function oauthServicesConfigured() {
  if (cachedConfigured === null) await oauthDepsOrNull();
  return cachedConfigured === true;
}

// Slug GitHub App — для ссылки «Выбрать репозитории» (не секрет).
export async function githubInstallUrl() {
  const deps = await oauthDepsOrNull();
  const slug = String(deps?.clientIds?.github?.slug ?? "").trim();
  return slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : "";
}

// Сброс кэша после сохранения секретов владельцем (adminOauthSetup).
export function resetOauthCache() {
  cachedDeps = null;
  cachedConfigured = null;
}
