// Защищённое хранилище секретов приложения (app_secrets): OAuth-креденшелы
// сервисов вводит владелец в админ-панели, наружу не возвращаются никогда.
// Шифрование AES-256-GCM ключом, выведенным из BOT_TOKEN (HKDF,
// sawap-secrets-v1:master); AAD = имя секрета — блоб, перенесённый на чужое
// имя, не расшифровывается. Решение владельца: ВСЕ ключи хранятся только в
// этой таблице в Telegram Serverless; в .env ничего нового не добавляется.

import { deriveMasterKey, deriveKeysRaw, encryptField, decryptField } from "./crypto.js";

// Рабочие ключи из секрета платформы (вызывается один раз, кэшируется в
// oauthDeps). Секрет в этот модуль приходит из secrets.js, в логи не пишется.
export async function secretsKeys(platformSecret) {
  const master = await deriveMasterKey(platformSecret);
  return deriveKeysRaw(master);
}

function aad(key, field) {
  return `app_secret|${key}|${field}`;
}

export async function saveAppSecret(deps, { key, data }) {
  const enc = await encryptField(deps.keys, aad(key, "data"), JSON.stringify(data ?? {}));
  await deps.dbq.upsertAppSecret({ key, enc, updatedAt: new Date() });
}

// → распарсенный объект | null. Ошибка расшифровки (чужой ключ/битые данные)
// — честный null с удалением? Нет: битые данные не удаляем молча, возвращаем
// null (эндпоинт покажет «не настроено», владелец введёт заново).
export async function loadAppSecret(deps, { key }) {
  const row = await deps.dbq.getAppSecret(key);
  if (!row?.enc) return null;
  try {
    const pt = await decryptField(deps.keys, aad(key, "data"), row.enc);
    const data = JSON.parse(pt);
    return data && typeof data === "object" ? data : null;
  } catch (_) {
    return null;
  }
}

export async function deleteAppSecret(deps, { key }) {
  await deps.dbq.deleteAppSecret(key);
}
