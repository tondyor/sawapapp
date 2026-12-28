import React, { useEffect, useState } from "react";

// Аватар с цепочкой фолбэков: прямая ссылка (t.me) → wsrv.nl → инициалы.
// Почему: photo_url из initData указывает на t.me, а t.me в российских
// сетях блокируется (WebView мини-аппа грузит картинку по обычному HTTPS —
// в отличие от самого Telegram, который ходит через MTProto). wsrv.nl —
// нейтральный картинки-CDN: сам забирает картинку с t.me и отдаёт со своих
// узлов, которые из российских сетей доступны. Если и прокси не ответил —
// показываем инициалы (как раньше при отсутствии фото).
//
// Флаг «t.me недоступен» живёт в localStorage сутки: пока он свеж, сразу
// начинаем с прокси, не тратя время на таймаут прямой ссылки. Когда прямая
// ссылка однажды загрузится (сеть разблокировали), флаг снимается.
const FLAG_KEY = "sawap.avatarProxy.v1";
const FLAG_TTL = 24 * 60 * 60 * 1000; // сутки

function proxyUrl(photoUrl) {
  return `https://wsrv.nl/?url=${encodeURIComponent(photoUrl)}&w=320`;
}

function directIsDead() {
  try {
    const v = JSON.parse(localStorage.getItem(FLAG_KEY) ?? "null");
    return Boolean(v?.at && Date.now() - v.at < FLAG_TTL);
  } catch (_) {
    return false;
  }
}

// stage: 0 — прямая ссылка, 1 — прокси, 2 — инициалы.
export default function Avatar({
  url,
  initials,
  imgClass,
  fallbackClass,
  fallbackTag = "span",
}) {
  const [stage, setStage] = useState(() => (!url ? 2 : directIsDead() ? 1 : 0));
  // photo_url мог обновиться (пользователь сменил фото) — начинаем заново.
  useEffect(() => {
    setStage(!url ? 2 : directIsDead() ? 1 : 0);
  }, [url]);
  if (stage >= 2 || !url) {
    const Tag = fallbackTag;
    return <Tag className={fallbackClass}>{initials}</Tag>;
  }
  return (
    <img
      className={imgClass}
      src={stage === 0 ? url : proxyUrl(url)}
      alt=""
      onError={() => {
        if (stage === 0) {
          try {
            localStorage.setItem(FLAG_KEY, JSON.stringify({ at: Date.now() }));
          } catch (_) {}
          setStage(1);
        } else {
          setStage(2);
        }
      }}
      onLoad={() => {
        // Прямая ссылка жива — флаг недоступности больше не нужен.
        if (stage === 0) {
          try {
            localStorage.removeItem(FLAG_KEY);
          } catch (_) {}
        }
      }}
    />
  );
}
