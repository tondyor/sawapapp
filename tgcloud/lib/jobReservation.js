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
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')) < :ownerLimit
    AND (SELECT count(*) FROM jobs WHERE status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')) < :globalLimit
    AND (SELECT coalesce(sum(reserved_bytes), 0) FROM jobs WHERE tg_id = :tgId AND status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')) + :reservedBytes <= :ownerByteLimit
    AND (SELECT coalesce(sum(reserved_bytes), 0) FROM jobs WHERE status IN
      ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')) + :reservedBytes <= :globalByteLimit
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
