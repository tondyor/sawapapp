import { db } from "sdk";
import { and, eq } from "sdk/db";
import { jobs } from "../schema.js";
import { draftIdFor } from "./chatDraft.js";

// Единый оператор резервирует место, проверяет владельца и квоты. Уникальные
// индексы исключают гонки параллельных запросов и повторный requestId.
export const RESERVE_JOB_SQL = `INSERT INTO jobs
  (job_id, tg_id, conversation_id, request_id, turn_id, draft_id, status, stop_requested, event_seq, reserved_bytes,
    final_reserve_bytes, owner_byte_limit, global_byte_limit, request_snapshot, history_version, created_at, updated_at)
  SELECT :jobId, :tgId, :conversationId, :requestId, :turnId, :draftId, 'preparing', 0, 0, :reservedBytes,
    :finalReserveBytes, :ownerByteLimit, :globalByteLimit, :snapshot,
    (SELECT history_version + 1 FROM conversations WHERE id=:conversationId AND tg_id=:tgId), :now, :now
  WHERE EXISTS (SELECT 1 FROM conversations WHERE id = :conversationId AND tg_id = :tgId AND deleting_at IS NULL)
    AND (SELECT count(*) FROM jobs WHERE tg_id = :tgId AND status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (status='preparing' AND coalesce(json_extract(input_snapshot,'$.waitingCapacity'),0)=1)) < :ownerLimit
    AND (SELECT count(*) FROM jobs WHERE status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (status='preparing' AND coalesce(json_extract(input_snapshot,'$.waitingCapacity'),0)=1)) < :globalLimit
    AND (SELECT coalesce(sum(reserved_bytes), 0) FROM jobs WHERE tg_id = :tgId AND status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (status='preparing' AND coalesce(json_extract(input_snapshot,'$.waitingCapacity'),0)=1)) + :reservedBytes <= :ownerByteLimit
    AND (SELECT coalesce(sum(reserved_bytes), 0) FROM jobs WHERE status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (status='preparing' AND coalesce(json_extract(input_snapshot,'$.waitingCapacity'),0)=1)) + :reservedBytes <= :globalByteLimit
  ON CONFLICT DO NOTHING`;

export async function reserveJob({ jobId, tgId, conversationId, requestId, turnId, ownerLimit, globalLimit,
  inputBytes, finalReserveBytes, ownerByteLimit, globalByteLimit, inputSnapshot }) {
  if (![jobId, requestId, turnId].every(x => typeof x === "string" && x.length > 0 && x.length <= 160) ||
      ![tgId, conversationId, ownerLimit, globalLimit, finalReserveBytes, ownerByteLimit, globalByteLimit].every(x => Number.isSafeInteger(x) && x > 0) ||
      !Number.isSafeInteger(inputBytes) || inputBytes < 0 || !Number.isSafeInteger(inputBytes + finalReserveBytes) ||
      !inputSnapshot || typeof inputSnapshot !== "object" || Array.isArray(inputSnapshot)) {
    throw new Error("Некорректные параметры задания");
  }
  const snapshot = JSON.stringify(inputSnapshot);
  const snapshotBytes = new TextEncoder().encode(snapshot).byteLength;
  if (snapshotBytes > 20 * 1024 * 1024) {
    const error = new Error("Сообщение и вложения слишком большие"); error.code = "PAYLOAD_TOO_LARGE"; throw error;
  }
  if (snapshotBytes > inputBytes) throw new Error("Размер входных данных превышает резерв");
  const existing = await db.select().from(jobs).where(and(eq(jobs.tgId, tgId),
    eq(jobs.conversationId, conversationId), eq(jobs.requestId, requestId))).get();
  if (existing) {
    if (JSON.stringify(existing.requestSnapshot) !== snapshot) {
      const error = new Error("Идентификатор запроса уже использован"); error.code = "REQUEST_CONFLICT"; throw error;
    }
    return { job: existing, created: false };
  }
  const result = await db.run(RESERVE_JOB_SQL, { ":jobId": jobId, ":tgId": tgId,
    ":conversationId": conversationId, ":requestId": requestId, ":turnId": turnId, ":draftId": draftIdFor(turnId),
    ":now": Date.now(), ":ownerLimit": ownerLimit, ":globalLimit": globalLimit,
    ":reservedBytes": inputBytes + finalReserveBytes, ":finalReserveBytes":finalReserveBytes, ":ownerByteLimit": ownerByteLimit,
    ":globalByteLimit": globalByteLimit, ":snapshot": snapshot });
  const row = await db.select().from(jobs).where(and(eq(jobs.tgId, tgId),
    eq(jobs.conversationId, conversationId), eq(jobs.requestId, requestId))).get();
  if (!row) return { job: null, created: false };
  if (JSON.stringify(row.requestSnapshot) !== snapshot) {
    const error = new Error("Идентификатор запроса уже использован"); error.code = "REQUEST_CONFLICT"; throw error;
  }
  return { job: row, created: Number(result?.rowsAffected) === 1 };
}

// Храним ограниченный резерв входных данных, когда основная очередь полна.
// Ожидающая запись остаётся привязана к тому же requestId и jobId.
export async function reserveWaitingJob({ jobId, tgId, conversationId, requestId, turnId,
  inputBytes, finalReserveBytes, ownerByteLimit, globalByteLimit, inputSnapshot }) {
  const snapshot = JSON.stringify(inputSnapshot);
  const reservedBytes = inputBytes + finalReserveBytes;
  await db.run(`INSERT INTO jobs
    (job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,reserved_bytes,
      final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
    SELECT :jobId,:tgId,:conversationId,:requestId,:turnId,:draftId,'preparing',0,0,:reservedBytes,
      :finalReserveBytes,:ownerByteLimit,:globalByteLimit,:snapshot,'{"waitingCapacity":true}',c.history_version+1,:now,:now
    FROM conversations c WHERE c.id=:conversationId AND c.tg_id=:tgId AND c.deleting_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.tg_id=:tgId AND j.conversation_id=:conversationId
        AND j.status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing'))
      AND (SELECT count(*) FROM jobs j WHERE j.tg_id=:tgId AND j.status='preparing' AND json_extract(j.input_snapshot,'$.waitingCapacity')=1) < 4
      AND (SELECT count(*) FROM jobs j WHERE j.status='preparing' AND json_extract(j.input_snapshot,'$.waitingCapacity')=1) < 32
      AND (SELECT coalesce(sum(j.reserved_bytes),0) FROM jobs j WHERE j.tg_id=:tgId AND j.status='preparing' AND json_extract(j.input_snapshot,'$.waitingCapacity')=1) + :reservedBytes <= 134217728
      AND (SELECT coalesce(sum(j.reserved_bytes),0) FROM jobs j WHERE j.status='preparing' AND json_extract(j.input_snapshot,'$.waitingCapacity')=1) + :reservedBytes <= 536870912
    ON CONFLICT DO NOTHING`, { ':jobId':jobId, ':tgId':tgId, ':conversationId':conversationId,
      ':requestId':requestId, ':turnId':turnId, ':draftId':draftIdFor(turnId), ':reservedBytes':reservedBytes,
      ':finalReserveBytes':finalReserveBytes, ':ownerByteLimit':ownerByteLimit, ':globalByteLimit':globalByteLimit,
      ':snapshot':snapshot, ':now':Date.now() });
  const row = await db.select().from(jobs).where(and(eq(jobs.tgId,tgId),eq(jobs.requestId,requestId))).get();
  if (row && JSON.stringify(row.requestSnapshot) !== snapshot) {
    const e = new Error("Идентификатор запроса уже использован"); e.code = "REQUEST_CONFLICT"; throw e;
  }
  return row ?? null;
}

// Переход в обычную очередь повторяем и ограничиваем теми же квотами.
export async function promoteWaitingJob({ jobId, tgId, conversationId, capacity }) {
  const n = Math.max(1,Math.min(8,Number(capacity) || 1));
  return db.run(`UPDATE jobs SET input_snapshot=NULL,updated_at=:now
    WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId
      AND status='preparing' AND json_extract(input_snapshot,'$.waitingCapacity')=1 AND coalesce(stop_requested,0)=0 AND input_message_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=jobs.conversation_id AND c.tg_id=jobs.tg_id
        AND c.deleting_at IS NULL AND c.history_version=jobs.history_version)
      AND EXISTS (SELECT 1 FROM messages m WHERE m.id=jobs.input_message_id AND m.job_id=jobs.job_id
        AND m.tg_id=jobs.tg_id AND m.conversation_id=jobs.conversation_id AND m.role='user')
      AND EXISTS (SELECT 1 FROM turns t WHERE t.turn_id=jobs.turn_id AND t.tg_id=jobs.tg_id
        AND t.conversation_id=jobs.conversation_id AND t.status='generating')
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.tg_id=jobs.tg_id AND j.conversation_id=jobs.conversation_id
        AND j.job_id<>jobs.job_id AND j.status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing'))
      AND (SELECT count(*) FROM jobs j WHERE j.tg_id=jobs.tg_id AND j.status IN
        ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (j.status='preparing' AND coalesce(json_extract(j.input_snapshot,'$.waitingCapacity'),0)=1)) < :ownerLimit
      AND (SELECT count(*) FROM jobs j WHERE j.status IN
        ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (j.status='preparing' AND coalesce(json_extract(j.input_snapshot,'$.waitingCapacity'),0)=1)) < :globalLimit
      AND (SELECT coalesce(sum(j.reserved_bytes),0) FROM jobs j WHERE j.tg_id=jobs.tg_id AND j.status IN
        ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (j.status='preparing' AND coalesce(json_extract(j.input_snapshot,'$.waitingCapacity'),0)=1)) + jobs.reserved_bytes <= :ownerByteLimit
      AND (SELECT coalesce(sum(j.reserved_bytes),0) FROM jobs j WHERE j.status IN
        ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing') AND NOT (j.status='preparing' AND coalesce(json_extract(j.input_snapshot,'$.waitingCapacity'),0)=1)) + jobs.reserved_bytes <= :globalByteLimit`,
    { ':jobId':jobId, ':tgId':tgId, ':conversationId':conversationId, ':now':Date.now(),
      ':ownerLimit':Math.max(2,n*2), ':globalLimit':Math.max(8,n*8),
      ':ownerByteLimit':96*1024*1024, ':globalByteLimit':Math.max(96,n*48)*1024*1024 });
}
