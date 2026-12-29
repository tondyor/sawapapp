// ЕДИНСТВЕННЫЙ путь к нейросетям — телефон-сервер (Android + Termux).
// Задание уходит вебхуком POST /task на туннельный адрес телефона
// (settings -> PHONE_RELAY_URL, телефон прописывает его сам через manage/run).
// SSE-стрим модели возвращается в ответе того же вебхука — отдельного
// обратного канала нет: эндпоинты платформы принимают только Telegram initData.
// Прямых обращений сервера к NVIDIA не существует: ключ NVIDIA на сервере
// не хранится и в задеплоенный код не попадает.
// Конверт AES-GCM обеспечивает конфиденциальность и подлинность запроса и ответа.
import { fetch } from "sdk";
import { db } from "sdk";
import { eq } from "sdk/db";
import { settings } from "../schema.js";
import { postJson } from "./relayHttp.js";
import { RELAY_SECRET } from "./secrets.js";
import { sealRequest, openResponse } from "./relayCrypto.js";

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

// Разрешены только адреса временных туннелей; путь, порт, userinfo и query запрещены.
function allowedRelayUrl(url) {
  return /^https:\/\/[a-z0-9-]+\.(?:trycloudflare\.com|loca\.lt|localtunnel\.me)$/i.test(url);
}
async function exchange(path, payload) {
  const url = await getRelayUrl();
  if (!allowedRelayUrl(url)) throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
  const envelope = await sealRequest(RELAY_SECRET, path, payload);
  const res = await postJson(fetch, `${url}${path}`, envelope, { "Content-Type": "application/json" });
  let parsed;
  try { parsed = JSON.parse(await res.text()); } catch (_) { throw new Error("relay: invalid response"); }
  const text = await openResponse(RELAY_SECRET, path, envelope, res.status, parsed);
  if (!res.ok) throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже.");
  return text;
}
export async function relayChat(body, path = "/chat/completions") {
  const text = await exchange("/task", { path, body });
  return { ok: true, text: async () => text };
}
export async function relayJson(path, body = {}) {
  try { return JSON.parse(await exchange("/task", { path, body })); }
  catch (_) { throw new Error("Ответ задерживается. Попробуйте ещё раз немного позже."); }
}
export async function sendTaskAsync(payload) {
  const text = await exchange("/task", payload);
  let result;
  try { result = JSON.parse(text); } catch (_) { throw new Error("relay: invalid response"); }
  if (result?.ok !== true || result?.accepted !== true) throw new Error("relay: task not accepted");
  return result;
}
export async function sendAskAnswer({ turnId, nonce, answers }) {
  const text = await exchange("/task", { type: "ask_answer", turnId, nonce, answers: Array.isArray(answers) ? answers : [] });
  try { return JSON.parse(text); } catch (_) { throw new Error("relay: invalid response"); }
}
export async function sendCancel(turnOrJob, nonce) {
  const isJob = turnOrJob && typeof turnOrJob === "object";
  const payload = isJob
    ? { jobId: turnOrJob.jobId, attemptId: turnOrJob.attemptId }
    : { turnId: turnOrJob, nonce };
  if (isJob ? (!payload.jobId || !payload.attemptId) : (!payload.turnId || !payload.nonce)) return false;
  try {
    const result = JSON.parse(await exchange("/cancel", payload));
    return result?.ok === true;
  } catch (_) { return false; }
}

// Сверка не трактует ошибку сети как отсутствие попытки. Ответ absent
// допускается только при атомарной блокировке запоздавшего приёма телефоном.
export async function reconcileJobAttempt({ jobId, tgId, conversationId, attemptId }) {
  if (![jobId, attemptId].every(v => typeof v === "string" && v.length > 0) ||
      ![tgId, conversationId].every(v => Number.isSafeInteger(v) && v > 0)) throw new Error("Некорректная попытка задания");
  try {
    const response = JSON.parse(await exchange("/task", { type: "job_status", jobId, tgId, conversationId, attemptId }));
    if (response?.ok !== true || !["active", "terminal", "absent", "unknown"].includes(response.state)) return "unknown";
    if (response.state === "absent" && response.fenced !== true) return "unknown";
    return response.state;
  } catch (_) { return "unknown"; }
}
export async function sendJobAnswer({ jobId, attemptId, tgId, conversationId, nonce, answers }) {
  if (![jobId, attemptId, nonce].every(v => typeof v === "string" && v) ||
      ![tgId, conversationId].every(v => Number.isSafeInteger(v) && v > 0) || !Array.isArray(answers)) throw new Error("Некорректный ответ на вопрос");
  const text = await exchange("/task", { type: "ask_answer", jobId, attemptId, tgId, conversationId, nonce, answers });
  return JSON.parse(text);
}
