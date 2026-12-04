// Мост OAuth-колбэка (два режима, см. lib/oauthCb.js):
//  - browser: провайдер вернул ?code&state в обычный браузер (initData нет) —
//    мгновенный перепрыг на t.me/<bot>?startapp=... ; Telegram запустит Mini App.
//  - telegram: Mini App запущен по start_param=cb_... — вызываем
//    initData-защищённый oauthCallback и показываем результат.
import React, { useEffect, useState } from "react";
import { haptic } from "../lib/tg.js";
import {
  buildTmeUrl,
  buildBridgePayload,
  parseBridgePayload,
  decodeGhPayload,
} from "../lib/oauthCb.js";
import { oauthCallback, githubManifestConvert } from "../lib/api.js";

const SERVICE_TITLES = { github: "GitHub", gmail: "Gmail" };

function resultView(res) {
  if (!res) return { text: "Завершаем авторизацию…" };
  if (res.ok) {
    if (res.setup) return { ok: true, text: "GitHub настроен. Теперь подключите его тумблером в SAWAP." };
    const svc = SERVICE_TITLES[res.service] ?? "Сервис";
    return {
      ok: true,
      text: res.accountLabel
        ? `${svc} подключён — ${res.accountLabel}`
        : `${svc} подключён`,
    };
  }
  const errors = {
    invalid_state: "Ссылка устарела. Подключите сервис заново в настройках.",
    not_configured: "Сервис ещё не настроен.",
    exchange_failed: "Не удалось завершить подключение. Попробуйте ещё раз.",
    network: "Нет связи с сервером. Проверьте соединение и попробуйте ещё раз.",
    bad_payload: "Некорректная ссылка авторизации.",
    not_set_up: "Сервис ещё не настроен.",
    forbidden: "Настройка доступна только владельцу.",
    convert_failed: "Ссылка настройки устарела. Создайте приложение заново.",
  };
  return { text: errors[res.error] ?? "Что-то пошло не так. Попробуйте ещё раз." };
}

export default function OauthBridge({ bridge }) {
  const [result, setResult] = useState(null);
  const [tmeUrl, setTmeUrl] = useState(null);

  // Режим browser: строим t.me-ссылку и сразу прыгаем (с фолбэк-кнопкой).
  // Username бота (публичное значение) кладётся в localStorage при oauthStart —
  // эта страница открыта вне Telegram, серверу она ничего не должна.
  // Два вида колбэка: обычный OAuth (?code&state) и настройка GitHub
  // (Manifest flow, ?ghsetup=1&code).
  useEffect(() => {
    if (bridge.mode !== "browser") return;
    const isSetup = Boolean(bridge.ghsetup);
    let botUsername = "";
    try {
      botUsername = String(
        window.localStorage.getItem("sawap_oauth_bot") ?? "",
      );
    } catch (_) {}
    if (!botUsername) {
      setResult({ error: "not_set_up" });
      return;
    }
    let startapp;
    try {
      startapp = isSetup
        ? buildGhSetupPayload(bridge.code)
        : buildBridgePayload(bridge.state, bridge.code);
    } catch (_) {
      setResult({ error: "bad_payload" });
      return;
    }
    let url;
    try {
      url = buildTmeUrl(botUsername, startapp);
    } catch (_) {
      setResult({ error: "bad_payload" });
      return;
    }
    setTmeUrl(url);
    const t = setTimeout(() => {
      try {
        window.location.replace(url);
      } catch (_) {}
    }, 400);
    return () => clearTimeout(t);
  }, [bridge]);

  // Режим telegram: Mini App открыли по startapp=cb_... (OAuth) или
  // gh_... (настройка GitHub) — финализируем соответствующим эндпоинтом.
  useEffect(() => {
    if (bridge.mode !== "telegram") return;
    const sp = String(bridge.startParam);
    if (sp.startsWith("gh_")) {
      const code = decodeGhPayload(sp.slice(3));
      if (!code) {
        setResult({ error: "bad_payload" });
        return;
      }
      githubManifestConvert(code)
        .then((r) =>
          setResult(r?.ok ? { ok: true, setup: true } : { error: r?.error ?? "network" }),
        )
        .catch(() => setResult({ error: "network" }));
      return;
    }
    const parsed = parseBridgePayload(sp);
    if (!parsed) {
      setResult({ error: "bad_payload" });
      return;
    }
    oauthCallback({ payload: sp.slice(3) })
      .then((r) =>
        setResult(
          r?.ok
            ? { ok: true, service: r.service, accountLabel: r.accountLabel }
            : { error: r?.error ?? "network" },
        ),
      )
      .catch(() => setResult({ error: "network" }));
  }, [bridge]);

  const view = resultView(result);
  const backToApp = () => {
    haptic();
    try {
      window.location.replace("/");
    } catch (_) {}
  };

  return (
    <div className="oauth-bridge">
      <div className="oauth-bridge-card">
        <div className="oauth-bridge-title">
          {view.ok ? "Готово" : "SAWAP"}
        </div>
        <div className="oauth-bridge-text">{view.text}</div>
        {bridge.mode === "browser" && tmeUrl && (
          <button
            className="oauth-bridge-btn"
            onClick={() => {
              haptic();
              window.location.replace(tmeUrl);
            }}
          >
            Открыть SAWAP в Telegram
          </button>
        )}
        {bridge.mode === "telegram" && (
          <button className="oauth-bridge-btn" onClick={backToApp}>
            Открыть SAWAP
          </button>
        )}
      </div>
    </div>
  );
}
