import { db } from "sdk";

// Запись попытки опережает захват. Если процесс упадёт между операторами,
// id останется занят в журнале; новое назначение использует другой id.
export const RECORD_ATTEMPT_SQL = `INSERT INTO job_attempts
  (attempt_id, job_id, tg_id, conversation_id, state, created_at, updated_at)
  SELECT :attemptId, job_id, tg_id, conversation_id, 'reserved', :now, :now FROM jobs
  WHERE job_id = :jobId AND tg_id = :tgId AND conversation_id = :conversationId AND status = 'queued'
  ON CONFLICT(attempt_id) DO NOTHING`;

export const CLAIM_ATTEMPT_SQL = `UPDATE jobs SET status = 'dispatching',
  attempt_id = :attemptId, event_seq = 0, lease_until = :leaseUntil, updated_at = :now
  WHERE job_id = :jobId AND tg_id = :tgId AND conversation_id = :conversationId AND status = 'queued'
    AND EXISTS (SELECT 1 FROM job_attempts a WHERE a.attempt_id = :attemptId
      AND a.job_id = jobs.job_id AND a.tg_id = jobs.tg_id
      AND a.conversation_id = jobs.conversation_id AND a.state = 'reserved')
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = jobs.conversation_id AND c.tg_id = jobs.tg_id
      AND c.deleting_at IS NULL AND c.history_version = jobs.history_version)
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id = jobs.input_message_id AND m.tg_id = jobs.tg_id
      AND m.conversation_id = jobs.conversation_id AND m.role = 'user')
    AND EXISTS (SELECT 1 FROM settings s WHERE s.key = 'PHONE_CAPACITY_AT'
      AND CAST(s.value AS INTEGER) = :capacityAt AND :capacityAt >= :now - :capacityMaxAge)
    AND EXISTS (SELECT 1 FROM settings s WHERE s.key = 'PHONE_CAPACITY'
      AND json_extract(s.value, '$.freeSlots') = :freeSlots)
    AND (NOT EXISTS (SELECT 1 FROM settings s WHERE s.key = 'PHONE_TUNNEL_OK' AND s.value = '0')
      OR EXISTS (SELECT 1 FROM settings s WHERE s.key = 'PHONE_CAPACITY'
        AND CASE WHEN json_valid(s.value) THEN
          json_type(s.value, '$.canPull') = 'true' AND json_type(s.value, '$.ready') = 'integer'
          AND json_extract(s.value, '$.ready') = 1 ELSE 0 END))
    AND (SELECT count(*) FROM jobs active JOIN job_attempts a ON a.attempt_id = active.attempt_id
      WHERE active.status = 'dispatching' OR (active.status IN ('running','waiting_question')
        AND a.created_at >= :capacityAt)) < :freeSlots`;

export async function reserveAttempt({ jobId, tgId, conversationId, attemptId, leaseUntil, capacityAt, freeSlots, capacityMaxAge }) {
  if (typeof jobId !== "string" || !jobId || typeof attemptId !== "string" || !attemptId ||
      ![tgId, conversationId, leaseUntil, capacityAt, freeSlots, capacityMaxAge].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Некорректная попытка задания");
  }
  const params = { ":jobId": jobId, ":tgId": tgId, ":conversationId": conversationId,
    ":attemptId": attemptId, ":now": Date.now() };
  const inserted = await db.run(RECORD_ATTEMPT_SQL, params);
  if (Number(inserted?.rowsAffected) !== 1) return false;
  const claimed = await db.run(CLAIM_ATTEMPT_SQL, { ...params, ":leaseUntil": leaseUntil,
    ":capacityAt": capacityAt, ":freeSlots": freeSlots, ":capacityMaxAge": capacityMaxAge });
  return Number(claimed?.rowsAffected) === 1;
}
