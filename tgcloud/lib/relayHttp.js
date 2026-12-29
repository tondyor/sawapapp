// POST с жёстким таймаутом для вебхуков релея (телефон). Без таймаута
// fetch висит до дефолтных 300 с undici: sweepTurns замирает, Mini App
// молчит десятки секунд. Чистый модуль (без sdk) — покрыт юнит-тестами;
// fetch передаётся параметром, потому что в изоляте доступен sdk-fetch.

// Дефолт: телефон отвечает «принято» мгновенно; 12 с — запас на слабую сеть.
export const RELAY_TIMEOUT_MS = 12000;

export async function postJson(fetchImpl, url, body, headers = {}, timeoutMs = RELAY_TIMEOUT_MS) {
  const init = {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify(body ?? {}),
  };
  // В изоляторе Telegram Serverless нет ни AbortSignal, ни таймеров (проба
  // 21.12.2026: typeof AbortSignal/setTimeout === "undefined") — безусловный
  // AbortSignal.timeout валил любую отправку на телефон до сетевого вызова.
  // Таймаут включается только там, где примитив реально есть (Node/тесты).
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
    init.signal = AbortSignal.timeout(timeoutMs);
  const res = await fetchImpl(url, init);
  return res;
}
