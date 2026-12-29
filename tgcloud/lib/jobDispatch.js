import { db } from "sdk";
import { and, eq, inArray, sql } from "sdk/db";
import { jobs, settings } from "../schema.js";
import { reserveAttempt } from "./jobAttempt.js";
import { sendTaskAsync } from "./relay.js";

export const CAPACITY_MAX_AGE = 180000;
export const ATTEMPT_LEASE_MS = 300000;
export const MAX_JOB_BYTES = 20 * 1024 * 1024;
const millis = value => value instanceof Date ? value.getTime() : Number(value || 0);
function newAttemptId() {
  const bytes = new Uint8Array(24); globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
}
// Сначала обслуживаются пользователи с меньшим числом занятых мест, затем
// старейшая заявка. Старение не даёт пользователю с нагрузкой голодать.
export function rankJobs(queued, active, now = Date.now()) {
  const counts = new Map();
  for (const j of active) counts.set(j.tgId, (counts.get(j.tgId) || 0) + 1);
  return queued.filter(j => !j.availableAt || millis(j.availableAt) <= now).sort((a, b) => {
    const score = j => (counts.get(j.tgId) || 0) - Math.max(0, now - millis(j.createdAt)) / 300000;
    return score(a) - score(b) || millis(a.createdAt) - millis(b.createdAt) || String(a.jobId).localeCompare(String(b.jobId));
  });
}
export async function dispatchJob({ send = sendTaskAsync } = {}) {
  const now = Date.now();
  const values = await db.select().from(settings).where(inArray(settings.key, ["PHONE_CAPACITY", "PHONE_CAPACITY_AT", "PHONE_TUNNEL_OK", "RELAY_LAST_SEEN"])).all();
  const map = Object.fromEntries(values.map(row => [row.key, row.value]));
  let capacity; try { capacity = JSON.parse(map.PHONE_CAPACITY); } catch (_) { return { dispatched: false }; }
  const capacityAt = Number(map.PHONE_CAPACITY_AT), freeSlots = Number(capacity?.freeSlots);
  const pullReady = capacity?.canPull === true && capacity?.ready === 1;
  if (!Number.isSafeInteger(capacityAt) || capacityAt > now || now - capacityAt > CAPACITY_MAX_AGE ||
      !Number.isSafeInteger(freeSlots) || freeSlots <= 0 || (map.PHONE_TUNNEL_OK === "0" && !pullReady)) return { dispatched: false };
  // Учитываем уже захваченные после последнего heartbeat места до создания
  // новых записей журнала. Атомарную повторную проверку делает reserveAttempt.
  const used = await db.all(sql`SELECT count(*) AS n FROM jobs j JOIN job_attempts a ON a.attempt_id=j.attempt_id
    WHERE j.status='dispatching' OR (j.status IN ('running','waiting_question') AND a.created_at >= ${capacityAt})`);
  if (Number(used?.[0]?.n || 0) >= freeSlots) return { dispatched: false };
  // Не загружаем содержимое и всю очередь. По одному старейшему заданию на
  // владельца, приоритет владельцам, которых давно не обслуживали.
  const ordered = await db.all(sql`SELECT j.job_id AS jobId, j.tg_id AS tgId, j.conversation_id AS conversationId
    FROM jobs j WHERE j.status='queued' AND (j.available_at IS NULL OR j.available_at <= ${now})
    AND NOT EXISTS (SELECT 1 FROM jobs older WHERE older.status='queued' AND older.tg_id=j.tg_id
      AND (older.available_at IS NULL OR older.available_at <= ${now})
      AND (older.created_at < j.created_at OR (older.created_at=j.created_at AND older.job_id<j.job_id)))
    ORDER BY (SELECT count(*) FROM jobs active WHERE active.tg_id=j.tg_id
      AND active.status IN ('dispatching','running','waiting_question')) - CAST(max(0, (${now} - j.created_at)) / 300000 AS INTEGER),
      coalesce((SELECT max(a.created_at) FROM job_attempts a WHERE a.tg_id=j.tg_id
        ), j.created_at), j.created_at, j.job_id LIMIT 16`);
  for (const row of ordered) {
    const attemptId = newAttemptId();
    const identity = { jobId: row.jobId, tgId: row.tgId, conversationId: row.conversationId, attemptId };
    if (!await reserveAttempt({ ...identity, leaseUntil: now + ATTEMPT_LEASE_MS, capacityAt, freeSlots, capacityMaxAge: CAPACITY_MAX_AGE })) continue;
    // Полезная нагрузка читается только при действующем захвате и совпадении
    // владельца, версии истории и исходного сообщения.
    const current = await db.select({ inputSnapshot: jobs.inputSnapshot }).from(jobs).where(and(
      eq(jobs.jobId, row.jobId), eq(jobs.tgId, row.tgId), eq(jobs.conversationId, row.conversationId),
      eq(jobs.attemptId, attemptId), eq(jobs.status, "dispatching"),
      sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id = ${jobs.conversationId} AND c.tg_id = ${jobs.tgId} AND c.deleting_at IS NULL AND c.history_version = ${jobs.historyVersion})`,
      sql`EXISTS (SELECT 1 FROM messages m WHERE m.id = ${jobs.inputMessageId} AND m.tg_id = ${jobs.tgId} AND m.conversation_id = ${jobs.conversationId} AND m.role = 'user')`)).get();
    if (!current?.inputSnapshot?.payload) return { dispatched: false, reason: "invalid_snapshot" };
    const command = { type: "job", ...identity, payload: current.inputSnapshot.payload };
    if (new TextEncoder().encode(JSON.stringify(command)).length > MAX_JOB_BYTES) {
      await db.update(jobs).set({ status: "result_ready", error: "PAYLOAD_TOO_LARGE", updatedAt: new Date() }).where(and(
        eq(jobs.jobId, row.jobId), eq(jobs.tgId, row.tgId), eq(jobs.conversationId, row.conversationId), eq(jobs.attemptId, attemptId), eq(jobs.status, "dispatching"))).run();
      return { dispatched: false, reason: "PAYLOAD_TOO_LARGE" };
    }
    // При неработающем туннеле телефон забирает именно эту попытку сам.
    // Повторно читаем признак перед отправкой: heartbeat мог изменить его
    // после резервирования. Неопределённость сохраняет dispatching.
    const tunnel = await db.select().from(settings).where(eq(settings.key, "PHONE_TUNNEL_OK")).get();
    if (map.PHONE_TUNNEL_OK === "0" || tunnel?.value === "0")
      return { dispatched: false, reason: "awaiting_pull" };
    try {
      await send(command);
      await db.update(jobs).set({ status: "running", updatedAt: new Date() }).where(and(
        eq(jobs.jobId, row.jobId), eq(jobs.tgId, row.tgId), eq(jobs.conversationId, row.conversationId), eq(jobs.attemptId, attemptId), eq(jobs.status, "dispatching"))).run();
      return { dispatched: true };
    } catch (_) {
      // Неизвестный результат: восстановление сверяет именно этот attemptId.
      return { dispatched: false, reason: "uncertain" };
    }
  }
  return { dispatched: false };
}
