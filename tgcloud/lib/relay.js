// ЕДИНСТВЕННЫЙ путь к нейросетям — телефон-сервер (Android + Termux).
// Задание уходит вебхуком POST /task на туннельный адрес телефона
// (settings -> PHONE_RELAY_URL, телефон прописывает его сам через manage/run).
// SSE-стрим модели возвращается в ответе того же вебхука — отдельного
// обратного канала нет: эндпоинты платформы принимают только Telegram initData.
// Прямых обращений сервера к NVIDIA не существует: ключ NVIDIA на сервере
// не хранится и в задеплоенный код не попадает.
// Аутентификация вебхука — заголовок X-SAWAP-KEY с BOT_TOKEN из secrets.js.
import { fetch } from "sdk";
import { db } from "sdk";
import { eq } from "sdk/db";
import { settings } from "../schema.js";
import { postJson } from "./relayHttp.js";
import { BOT_TOKEN } from "./secrets.js";

export const RELAY_SETTING_KEY = "PHONE_RELAY_URL";

// Запас на квоту manage/run (Этап B): 429 может задержать heartbeat/ingest
// на два цикла по минуте плюс ретраи, при живом стриме RELAY_LAST_SEEN
// обновляет phoneIngest. Четыре минуты полной тишины — релей реально мёртв.
export const RELAY_STALE_MS = 240e3;

// Телефон шлёт heartbeat раз в минуту и сам сообщает, живой ли публичный
// туннель (PHONE_TUNNEL_OK). Если туннеля нет или последний признак жизни
// (heartbeat или phoneIngest) старше запаса выше, релей недоступен: ждать
// его бессмысленно, ход/таск закрывается честно.
export async function relayUnavailable() {
  try {
    const rows = await db.select().from(settings).all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const seen = Number(map.RELAY_LAST_SEEN || 0);
    const fresh = seen > 0 && Date.now() - seen < RELAY_STALE_MS;
    const tunnelOk = map.PHONE_TUNNEL_OK !== "0";
    return !fresh || !tunnelOk;
  } catch (_) {
    return false;
  }
}

export async function getRelayUrl() {
  try {
    const row = await db
      .select()
      .from(settings)
      .where(eq(settings.key, RELAY_SETTING_KEY))
      .get();
    const v = String(row?.value ?? "").trim();
    return v ? v.replace(/\/+$/, "") : "";
  } catch (_) {
    return "";
  }
}

// Отправляет задание на телефон и возвращает Response (SSE-стрим модели
// либо JSON для служебных путей). Телефон не зарегистрирован — жёсткая
// ошибка: обходного пути к нейросетям нет и не должно быть.
export async function relayChat(
  body,
  path = "/chat/completions",
) {
  const url = await getRelayUrl();
  if (!url) {
    const e = new Error(
      "Ответ задерживается. Попробуйте ещё раз немного позже.",
    );
    e.code = "RELAY_NOT_CONFIGURED";
    throw e;
  }
  const res = await postJson(
    fetch,
    `${url}/task`,
    { path, body },
    {
      "Content-Type": "application/json",
      "X-SAWAP-KEY": BOT_TOKEN || "",
      "X-Swap-Key": BOT_TOKEN || "",
      Accept: "text/event-stream",
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // В интерфейс уходит человеческий текст; технические детали остаются
    // в журнале телефона.
    console.log("relay error", path, res.status, String(text).slice(0, 200));
    throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
  }
  return res;
}

// Служебные JSON-запросы через телефон (например, список моделей /models).
export async function relayJson(path, body = {}) {
  const res = await relayChat(body, path);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new Error(`relay ${path}: некорректный JSON в ответе`);
  }
}

// АСИНХРОННАЯ отправка задания на телефон: телефон отвечает «принято» сразу,
// стрим модели живёт на телефоне сколько угодно; куски приходят обратно
// короткими колбэками manage/run (phoneIngest), финал — phoneAdvance.
// Изолят НИКОГДА не ждёт модель — нарезки размышлений больше нет.
export async function sendTaskAsync(payload) {
  const url = await getRelayUrl();
  if (!url) {
    const e = new Error(
      "Ответ задерживается. Попробуйте ещё раз немного позже.",
    );
    e.code = "RELAY_NOT_CONFIGURED";
    throw e;
  }
  const res = await postJson(
    fetch,
    `${url}/task`,
    payload,
    {
      "Content-Type": "application/json",
      "X-SAWAP-KEY": BOT_TOKEN || "",
      "X-Swap-Key": BOT_TOKEN || "",
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // В интерфейс уходит человеческий текст; технические детали остаются
    // в журнале телефона.
    console.log("relay task error", payload?.kind, res.status, String(text).slice(0, 200));
    throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
  }
  return res;
}

// Доставка ответа пользователя на ask_user: вебхук /task type=ask_answer
// будит ожидающее задание на телефоне. Телефон отвечает коротким JSON.
export async function sendAskAnswer({ turnId, nonce, answers }) {
  const url = await getRelayUrl();
  if (!url) {
    const e = new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
    e.code = "RELAY_NOT_CONFIGURED";
    throw e;
  }
  const res = await postJson(
    fetch,
    `${url}/task`,
    {
      type: "ask_answer",
      turnId,
      nonce,
      answers: Array.isArray(answers) ? answers : [],
    },
    {
      "Content-Type": "application/json",
      "X-SAWAP-KEY": BOT_TOKEN || "",
      "X-Swap-Key": BOT_TOKEN || "",
    },
  );
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    console.log("relay ask_answer error", res.status, String(text).slice(0, 200));
    throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return { ok: true };
  }
}

// Отмена текущей генерации на телефоне (пользователь остановил ход).
export async function sendCancel(turnId) {
  try {
    const url = await getRelayUrl();
    if (!url) return;
    await fetch(`${url}/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SAWAP-KEY": BOT_TOKEN || "",
        "X-Swap-Key": BOT_TOKEN || "",
      },
      body: JSON.stringify({ turnId }),
    });
  } catch (_) {}
}
