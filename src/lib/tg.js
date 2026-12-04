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
  // Сворачивание/разворачивание и клавиатура меняют высоту вьюпорта, а
  // viewportStableHeight после восстановления бывает УСТАРЕВШЕЙ (больше
  // реального экрана) — приложение, собранное по ней, уводит низ (композер)
  // под невидимую границу. Поэтому высоту берём из ФАКТИЧЕСКОГО события
  // viewportChanged / window.innerHeight и отдаём в CSS как --tg-vh.
  const setVh = (h) => {
    try {
      const v = Math.max(200, Math.round(Number(h) || 0));
      if (v > 0) document.documentElement.style.setProperty("--tg-vh", v + "px");
    } catch (_) {}
  };
  const applyViewport = (data) => {
    setVh(data?.height ?? tg.viewportStableHeight ?? window.innerHeight);
    try {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    } catch (_) {}
  };
  try {
    setVh(tg.viewportStableHeight || window.innerHeight);
    tg.onEvent?.("viewportChanged", applyViewport);
    tg.onEvent?.("contentSafeAreaChanged", applyViewport);
  } catch (_) {}
  try {
    document.addEventListener("visibilitychange", () => applyViewport());
    window.addEventListener("orientationchange", () => applyViewport());
    // resize = самый надёжный источник фактической видимой высоты.
    window.addEventListener("resize", () => setVh(window.innerHeight));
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
