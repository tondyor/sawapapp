// Локальное превью (vite preview на localhost) без Telegram SDK: запросы
// к эндпоинтам идут на /api/* того же origin, а превью-сервер проксирует их
// в прод и подписывает initData владельца (см. vite.config.js). Токен бота
// остаётся в процессе node и в браузер не попадает.
function isLocalHost() {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname ?? "";
  return host === "localhost" || host === "127.0.0.1";
}

function localServerless() {
  return {
    call(name, input, callback) {
      const cb = typeof callback === "function" ? callback : () => {};
      fetch(`/api/${name}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ?? {}),
      })
        .then(async (res) => {
          const data = await res.json().catch(() => null);
          if (!data || typeof data.ok !== "boolean") {
            throw {
              type: "HTTP_" + res.status,
              message: `Unexpected response from endpoint ${name} (HTTP ${res.status})`,
            };
          }
          if (!data.ok) {
            throw {
              type: data.error_type || "ENDPOINT_ERROR",
              message: data.description || `Endpoint ${name} failed`,
              parameters: data.parameters,
            };
          }
          cb(null, data.result);
        })
        .catch((err) =>
          cb(err ?? { type: "NETWORK", message: "Network error" }, null),
        );
    },
  };
}

// В локальном превью SDK-скрипт Telegram тоже загружается (без initData),
// поэтому подменяем Serverless на локальный, сохраняя остальные методы.
const webApp =
  typeof window !== "undefined" ? window.Telegram?.WebApp : void 0;
export const tg =
  isLocalHost() && !webApp?.initData
    ? { ...(webApp ?? {}), Serverless: localServerless() }
    : webApp;
export function initTelegram() {
  if (!tg) return;
  try {
    tg.ready();
  } catch (_) {}
  try {
    tg.expand();
  } catch (_) {}
  try {
    tg.disableVerticalSwipes?.();
  } catch (_) {}
  // Высоту приложения из JS НЕ берём никогда (на Android значения
  // viewportStableHeight / событий / innerHeight после сворачивания
  // приходят устаревшими или переходными). Высоту даёт браузер:
  // body fixed к вьюпорту + .app height:100% (см. styles.css).
  // Здесь только защитный сброс прокрутки документа на событиях Telegram.
  const resetScroll = () => {
    try {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    } catch (_) {}
  };
  try {
    tg.onEvent?.("viewportChanged", resetScroll);
    tg.onEvent?.("contentSafeAreaChanged", resetScroll);
  } catch (_) {}
  try {
    document.addEventListener("visibilitychange", resetScroll);
    window.addEventListener("orientationchange", resetScroll);
  } catch (_) {}
  try {
    tg.setHeaderColor("#070a12");
  } catch (_) {}
  try {
    tg.setBackgroundColor("#070a12");
  } catch (_) {}
}
export function callEndpoint(name, input = {}, { timeoutMs = 15e3 } = {}) {
  return new Promise((resolve, reject) => {
    if (!tg?.Serverless?.call) {
      reject({
        type: "NO_SDK",
        message: "Не удалось открыть приложение. Запустите его из чата с ботом SAWAP.",
      });
      return;
    }
    let timer;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timer = null;
        reject({
          type: "TIMEOUT",
          message: "Ответ задерживается. Попробуйте ещё раз.",
        });
      }, timeoutMs);
    }
    tg.Serverless.call(name, input, (err, result) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (err) reject(err);
      else resolve(result);
    });
  });
}
export function haptic(kind = "light") {
  try {
    tg?.HapticFeedback?.impactOccurred(kind);
  } catch (_) {}
}
export function isTelegram() {
  return Boolean(tg && tg.initData);
}
