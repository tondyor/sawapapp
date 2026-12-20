// POST с жёстким таймаутом для вебхуков релея (телефон). Без таймаута
// fetch висит до дефолтных 300 с undici: sweepTurns замирает, Mini App
// молчит десятки секунд. Чистый модуль (без sdk) — покрыт юнит-тестами;
// fetch передаётся параметром, потому что в изоляте доступен sdk-fetch.

// Дефолт: телефон отвечает «принято» мгновенно; 12 с — запас на слабую сеть.
export const RELAY_TIMEOUT_MS = 12000;

export async function postJson(fetchImpl, url, body, headers = {}, timeoutMs = RELAY_TIMEOUT_MS) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}
