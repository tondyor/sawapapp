import { db } from "sdk";
import { and, eq, inArray } from "sdk/db";
import { conversations, jobs, settings, messages } from "../schema.js";
import { ensureUser, getConversationById, getHistory } from "./chat.js";
import { reserveJob, reserveWaitingJob } from "./jobReservation.js";
import { resumePreparingJob } from "./jobPrepare.js";
import { MAX_MESSAGE_CHARS } from "./config.js";

const ACTIVE = ["preparing","queued","dispatching","running","waiting_question","result_ready","finalizing"];
const makeId = () => {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
  return `q-${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};
function error(code, message) { const e = new Error(message); e.code = code; return e; }
async function response(job) {
  const status = ["done","error","stopped"].includes(job.status) ? job.status : "generating";
  const out = { turnId:job.turnId,conversationId:job.conversationId,status,jobStatus:job.status,
    userMessageId:job.inputMessageId ?? null };
  if (job.status === "done" && job.answerMessageId) {
    const msg = await db.select().from(messages).where(and(eq(messages.id,job.answerMessageId),
      eq(messages.tgId,job.tgId),eq(messages.conversationId,job.conversationId))).get();
    if (msg) out.message = { id:msg.id,content:msg.content,meta:msg.meta ?? null };
  }
  if (job.status === "error") out.error = "Ответ не получен. Попробуйте отправить сообщение ещё раз.";
  return out;
}

export async function queueMode() {
  const rows = await db.select().from(settings).where(inArray(settings.key,["JOB_QUEUE_ENABLED","JOB_QUEUE_ACCEPTING"])).all();
  const values = Object.fromEntries(rows.map(r => [r.key,r.value]));
  return { enabled:values.JOB_QUEUE_ENABLED === "1", accepting:values.JOB_QUEUE_ACCEPTING === "1" };
}

async function newConversationForRequest(tgUser, requestId) {
  const user = await ensureUser(tgUser);
  const inserted = await db.run(`INSERT INTO conversations(user_id,tg_id,creation_request_id,created_at,updated_at)
    VALUES(:userId,:tgId,:requestId,:now,:now) ON CONFLICT(tg_id,creation_request_id) DO NOTHING`,
    { ":userId":user.id, ":tgId":tgUser.id, ":requestId":requestId, ":now":Math.floor(Date.now()/1000) });
  const conversation = await db.select().from(conversations).where(and(eq(conversations.tgId,tgUser.id),
    eq(conversations.creationRequestId,requestId))).get();
  return { conversation, created: Number(inserted?.rowsAffected) === 1 };
}

// Отказ очереди не должен оставлять пустой диалог в списке: созданный под
// запрос диалог удаляется, пока в нём нет ни сообщений, ни заданий.
async function discardEmptyConversation(conversationId, tgId) {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return;
  await db.run(`DELETE FROM conversations WHERE id=:conversationId AND tg_id=:tgId
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=conversations.id AND m.tg_id=conversations.tg_id)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.conversation_id=conversations.id AND j.tg_id=conversations.tg_id
      AND j.status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing'))`,
    { ":conversationId":conversationId, ":tgId":tgId });
}

export async function startQueuedTurn({ tgUser, text, conversationId, attachments = null, requestId,
  fromMessageId, editContent = null, model, effort, ask = null }) {
  const rawUserId = tgUser?.id;
  const userId = typeof rawUserId === "string" && /^[1-9][0-9]*$/.test(rawUserId)
    ? Number(rawUserId) : rawUserId;
  if (!Number.isSafeInteger(userId) || userId <= 0)
    throw error("UNAUTHORIZED", "Не удалось определить пользователя.");
  tgUser = { ...tgUser, id: userId };
  // Старые версии Mini App не передают идентификатор. Каждое такое обращение
  // получает новый ID; повтор старого клиента нельзя надёжно распознать.
  if (requestId == null) requestId = makeId();
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9._:-]{1,140}$/.test(requestId))
    throw error("BAD_REQUEST_ID","Некорректный идентификатор запроса");
  const request = { text:String(text ?? ""), attachments:attachments ?? null, fromMessageId:fromMessageId ?? null,
    editContent, model:model ?? null, effort:effort ?? null, ask, conversationId:conversationId ?? null };
  let existing = await db.select().from(jobs).where(and(eq(jobs.tgId,tgUser.id),eq(jobs.requestId,requestId))).get();
  if (existing) {
    if (JSON.stringify(existing.requestSnapshot?.request) !== JSON.stringify(request)) throw error("REQUEST_CONFLICT","Идентификатор запроса уже использован");
    if (existing.status === "preparing") {
      const prepared = await resumePreparingJob({ jobId:existing.jobId,tgId:tgUser.id,conversationId:existing.conversationId });
      existing = await db.select().from(jobs).where(and(eq(jobs.jobId,existing.jobId),eq(jobs.tgId,tgUser.id),
        eq(jobs.conversationId,existing.conversationId))).get() ?? existing;
      if (prepared.userMessageId && !existing.inputMessageId) existing = { ...existing, inputMessageId:prepared.userMessageId };
    }
    if (!conversationId && !fromMessageId && existing.status === "preparing" && !existing.inputMessageId)
      throw new Error("Не удалось сохранить сообщение. Повторите отправку.");
    return response(existing);
  }
  const mode = await queueMode();
  if (!mode.accepting) throw error("QUEUE_PAUSED","Приём сообщений временно приостановлен");
  const clean = String(text ?? "").trim();
  if (!fromMessageId && !clean && !(Array.isArray(attachments) && attachments.length)) throw error("EMPTY_MESSAGE","Пустое сообщение");
  if (clean.length > MAX_MESSAGE_CHARS || (editContent != null && String(editContent).trim().length > MAX_MESSAGE_CHARS))
    throw error("TOO_LONG","Сообщение слишком длинное");
  let conv, created = false;
  if (conversationId) conv = await getConversationById(Number(conversationId),tgUser.id);
  else ({ conversation:conv, created } = await newConversationForRequest(tgUser,requestId));
  if (!conv || conv.deletingAt) throw error("CONV_NOT_FOUND","Диалог не найден");
  if (fromMessageId) {
    const original = await db.select().from(messages).where(and(eq(messages.id,Number(fromMessageId)),
      eq(messages.tgId,tgUser.id),eq(messages.conversationId,conv.id),eq(messages.role,"user"))).get();
    if (!original) throw error("MESSAGE_NOT_FOUND","Сообщение не найдено");
    if (editContent != null && !String(editContent).trim()) throw error("EMPTY_MESSAGE","Пустое сообщение");
  }
  let history = created ? [] : await getHistory(conv.id,tgUser.id);
  if (fromMessageId) history = history.filter(m => Number(m.id) <= Number(fromMessageId));
  const requestSnapshot = { request, delivery:"miniapp" };
  const requestBytes = new TextEncoder().encode(JSON.stringify(requestSnapshot)).byteLength;
  const historyBytes = new TextEncoder().encode(JSON.stringify(history)).byteLength;
  // Первая оценка включает копию запроса в snapshot и в payload, историю и
  // запас на служебные поля. После сборки payload резерв уточняется в SQL.
  const inputBytes = requestBytes * 3 + historyBytes + 65536;
  if (requestBytes + historyBytes + 65536 > 20 * 1024 * 1024)
    throw error("PAYLOAD_TOO_LARGE","Сообщение и вложения слишком большие");
  let capacity = 1;
  try { const c = await db.select().from(settings).where(eq(settings.key,"PHONE_CAPACITY")).get();
    capacity = Math.max(1,Math.min(8,Number(JSON.parse(c?.value ?? "{}").freeSlots) || 1)); } catch (_) {}
  const jobId = makeId(), turnId = makeId();
  const result = await reserveJob({ jobId,tgId:tgUser.id,conversationId:conv.id,requestId,turnId,
    ownerLimit:Math.max(2,capacity * 2),globalLimit:Math.max(8,capacity * 8),
    inputBytes,finalReserveBytes:16*1024*1024,ownerByteLimit:96*1024*1024,
    globalByteLimit:Math.max(96,capacity * 48)*1024*1024,inputSnapshot:requestSnapshot });
  existing = result.job;
  if (!existing && !conversationId && !fromMessageId) {
    existing = await reserveWaitingJob({ jobId,tgId:tgUser.id,conversationId:conv.id,requestId,turnId,
      inputBytes,finalReserveBytes:16*1024*1024,ownerByteLimit:96*1024*1024,
      globalByteLimit:Math.max(96,capacity*48)*1024*1024,inputSnapshot:requestSnapshot });
  }
  if (!existing) {
    if (created) await discardEmptyConversation(conv.id, tgUser.id).catch(() => {});
    const busy = await db.select().from(jobs).where(and(eq(jobs.tgId,tgUser.id),eq(jobs.conversationId,conv.id),inArray(jobs.status,ACTIVE))).get();
    throw busy ? error("CONVERSATION_BUSY","В этом диалоге уже выполняется запрос") : error("QUEUE_FULL","Очередь сейчас заполнена");
  }
  const prepared = await resumePreparingJob({ jobId:existing.jobId,tgId:tgUser.id,conversationId:existing.conversationId });
  const current = await db.select().from(jobs).where(and(eq(jobs.jobId,existing.jobId),eq(jobs.tgId,tgUser.id),
    eq(jobs.conversationId,existing.conversationId))).get() ?? existing;
  if (!conversationId && !fromMessageId && current.status === "preparing" &&
      !current.inputMessageId && !prepared.userMessageId) {
    if (created) await discardEmptyConversation(conv.id, tgUser.id).catch(() => {});
    throw new Error("Не удалось сохранить сообщение. Повторите отправку.");
  }
  return response({ ...current, inputMessageId:current.inputMessageId ?? prepared.userMessageId ?? null });
}
