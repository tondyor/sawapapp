// Сборка deps для oauthStore. Архитектура (решение владельца): приложение
// зарегистрировано ОДИН РАЗ владельцем (админ-панель в приложении; креденшелы
// шифротекстом в app_secrets, ключ из BOT_TOKEN — агент их не видит);
// ПОЛЬЗОВАТЕЛИ только подтверждают авторизацию на платформе.

import { BOT_TOKEN } from "./secrets.js";
import { deriveMasterKey, deriveKeysRaw } from "./crypto.js";
import { oauthDbq } from "./oauthDb.js";
import { secretsKeys, loadAppSecret, saveAppSecret } from "./secretsStore.js";

let cachedDeps = null;

async function buildDeps() {
  const dbq = oauthDbq();
  const keys = await secretsKeys(BOT_TOKEN);
  // Креденшелы зарегистрированных приложений ('github'/'gmail' в app_secrets).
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
  if (!cachedDeps) cachedDeps = await buildDeps();
  return cachedDeps;
}

// Проверка конфигурации без возврата секретов (для mcpStatus).
export async function oauthServicesConfigured() {
  const deps = await oauthDepsOrNull();
  return Object.keys(deps.clientIds).length > 0;
}

// Slug GitHub App — для ссылки «Выбрать репозитории» (не секрет).
export async function githubInstallUrl() {
  const deps = await oauthDepsOrNull();
  const slug = String(deps?.clientIds?.github?.slug ?? "").trim();
  return slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : "";
}

// Сброс кэша после сохранения креденшелов владельцем (adminOauthSetup).
export function resetOauthCache() {
  cachedDeps = null;
}
