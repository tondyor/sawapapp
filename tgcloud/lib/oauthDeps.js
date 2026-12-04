// Сборка deps для oauthStore из секретов (secrets.js, генерируется из .env).
// Все ключи опциональны: пока владелец не добавил их в .env, oauthConfigured()
// = false, эндпоинты честно отвечают «не настроено», задания телефону идут
// без mcp-токенов. Ключи нигде не логируются.

import {
  OAUTH_ENC_KEY,
  GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET,
  GITHUB_APP_SLUG,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
} from "./secrets.js";
import { deriveKeys } from "./crypto.js";
import { oauthDbq } from "./oauthDb.js";

export function oauthConfigured() {
  return Boolean(
    OAUTH_ENC_KEY &&
      GITHUB_CLIENT_ID &&
      GITHUB_CLIENT_SECRET &&
      GOOGLE_CLIENT_ID &&
      GOOGLE_CLIENT_SECRET,
  );
}

let cachedDeps = null;

export async function oauthDepsOrNull() {
  if (!oauthConfigured()) return null;
  if (!cachedDeps) {
    cachedDeps = {
      dbq: oauthDbq(),
      fetch: globalThis.fetch,
      keys: await deriveKeys(OAUTH_ENC_KEY),
      clientIds: {
        github: { clientId: GITHUB_CLIENT_ID, clientSecret: GITHUB_CLIENT_SECRET },
        gmail: { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET },
      },
    };
  }
  return cachedDeps;
}

// Slug GitHub App (не секрет) — для ссылки «Выбрать репозитории».
export function githubInstallUrl() {
  const slug = String(GITHUB_APP_SLUG ?? "").trim();
  return slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : "";
}
