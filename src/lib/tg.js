export const tg =
  typeof window !== "undefined" ? window.Telegram?.WebApp : void 0;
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
