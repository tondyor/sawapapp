import { db } from "sdk";
import { and, eq, or, lte, isNull, sql } from "sdk/db";
import { jobs, jobAttempts } from "../schema.js";
import { reconcileJobAttempt, sendJobAnswer } from "./relay.js";
import { SAVE_STOPPED_SQL, PROJECT_STOPPED_SQL, stoppedMeta } from "./jobStop.js";
import { ATTEMPT_LEASE_MS } from "./jobDispatch.js";

// Один атомарный проход по просроченным попыткам, ожидающим pull. Целочисленные
// миллисекунды соответствуют timestamp_ms и не зависят от преобразования Date.
export const RENEW_PULL_LEASES_SQL = `UPDATE jobs SET lease_until=:leaseUntil
  WHERE status='dispatching' AND event_seq=0 AND coalesce(stop_requested,0)=0
    AND (lease_until IS NULL OR lease_until<=:now)
    AND EXISTS (SELECT 1 FROM settings s WHERE s.key='PHONE_CAPACITY_AT'
      AND CAST(s.value AS INTEGER) BETWEEN :oldest AND :now)
    AND EXISTS (SELECT 1 FROM settings s WHERE s.key='PHONE_CAPACITY' AND CASE
      WHEN json_valid(s.value) THEN json_type(s.value,'$.canPull')='true'
        AND json_type(s.value,'$.ready')='integer' AND json_extract(s.value,'$.ready')=1
      ELSE 0 END)
    AND EXISTS (SELECT 1 FROM job_attempts a WHERE a.attempt_id=jobs.attempt_id
      AND a.job_id=jobs.job_id AND a.tg_id=jobs.tg_id AND a.conversation_id=jobs.conversation_id AND a.state='reserved')
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=jobs.conversation_id AND c.tg_id=jobs.tg_id
      AND c.deleting_at IS NULL AND c.history_version=jobs.history_version)
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id=jobs.input_message_id AND m.tg_id=jobs.tg_id
      AND m.conversation_id=jobs.conversation_id AND m.role='user')`;

export async function renewPullLeases(now = Date.now()) {
  return db.run(RENEW_PULL_LEASES_SQL, { ':now': now, ':leaseUntil': now + ATTEMPT_LEASE_MS,
    ':oldest': now - 180000 });
}

// Только положительное доказательство fenced отсутствия позволяет повторить
// выдачу. Любая неопределённость сохраняет прежний attemptId.
export async function recoverAttempts({ reconcile = reconcileJobAttempt, now = Date.now() } = {}) {
  // dispatching может быть уже прочитан телефоном независимо от текущего
  // heartbeat. job_status(absent) заблокировал бы ещё не принятую попытку.
  // Обрабатываем её только проверяющим SQL выше, не вызывая reconcile.
  const row = await db.select({ jobId: jobs.jobId, tgId: jobs.tgId, conversationId: jobs.conversationId,
    attemptId: jobs.attemptId, status: jobs.status, eventSeq: jobs.eventSeq, leaseUntil: jobs.leaseUntil }).from(jobs)
    .where(and(eq(jobs.status, "running"),
      or(isNull(jobs.leaseUntil), lte(jobs.leaseUntil, now))))
    .orderBy(jobs.leaseUntil).limit(1).get();
  if (!row) return { checked: false };
  const leaseMs = row.leaseUntil == null ? null : Number(row.leaseUntil);
  if (leaseMs != null && !Number.isSafeInteger(leaseMs)) return { checked: false };
  const identity = { jobId: row.jobId, tgId: row.tgId, conversationId: row.conversationId, attemptId: row.attemptId };
  const owner = and(eq(jobs.jobId, row.jobId), eq(jobs.tgId, row.tgId), eq(jobs.conversationId, row.conversationId),
    eq(jobs.attemptId, row.attemptId), eq(jobs.eventSeq, row.eventSeq), eq(jobs.status, row.status),
    leaseMs == null ? isNull(jobs.leaseUntil) : eq(jobs.leaseUntil, leaseMs));
  const state = await reconcile(identity);
  if (state === "absent") {
    const changed = await db.update(jobs).set({ status: "queued", attemptId: null, leaseUntil: null, availableAt: new Date(now), updatedAt: new Date(now) }).where(owner).run();
    if (Number(changed?.rowsAffected) === 1)
      await db.update(jobAttempts).set({ state: "fenced", updatedAt: new Date(now) }).where(and(eq(jobAttempts.attemptId, row.attemptId),
        eq(jobAttempts.jobId, row.jobId), eq(jobAttempts.tgId, row.tgId), eq(jobAttempts.conversationId, row.conversationId))).run();
  } else {
    // terminal ждёт доставки событий из постоянного журнала телефона.
    await db.update(jobs).set({ leaseUntil: new Date(now + ATTEMPT_LEASE_MS) }).where(owner).run();
  }
  return { checked: true, state };
}

export const EXPIRE_QUESTION_SQL = `UPDATE jobs SET status='result_ready', error='QUESTION_TIMEOUT',
  question=json_set(question, '$.state', 'expired'), updated_at=:now
  WHERE status='waiting_question' AND json_valid(question)
    AND json_type(question, '$.storedAt')='integer'
    AND json_extract(question, '$.storedAt') <= :cutoff
    AND coalesce(json_extract(question, '$.state'), 'asked')='asked'`;
export const CANCEL_EXPIRED_SQL = `UPDATE job_attempts SET state='cancel_pending', updated_at=:now
  WHERE state='reserved' AND EXISTS (SELECT 1 FROM jobs j WHERE j.attempt_id=job_attempts.attempt_id
    AND j.job_id=job_attempts.job_id AND j.tg_id=job_attempts.tg_id AND j.conversation_id=job_attempts.conversation_id
    AND j.status IN ('result_ready','error') AND j.error='QUESTION_TIMEOUT')`;
export async function expireQuestions(now = Date.now()) {
  // Проверка состояния и времени в одном SQL защищает от гонки с ответом.
  await db.run(EXPIRE_QUESTION_SQL, { ":now": now, ":cutoff": now - 600000 });
  // Повтор после сбоя восстанавливает пропущенную постановку отмены.
  await db.run(CANCEL_EXPIRED_SQL, { ":now": now });
}

export async function recoverAnsweredQuestion({ send = sendJobAnswer } = {}) {
  // Сначала выбираются лишь идентификаторы, затем ответ только после проверки
  // владельца, версии и существования входного сообщения.
  const rows = await db.all(sql`SELECT j.job_id AS jobId, j.tg_id AS tgId, j.conversation_id AS conversationId
    FROM jobs j WHERE j.status='waiting_question' AND json_valid(j.question)
      AND json_extract(j.question, '$.state')='answered' ORDER BY j.updated_at LIMIT 1`);
  const id = rows[0]; if (!id) return { checked: false };
  const row = await db.select({attemptId:jobs.attemptId, question:jobs.question}).from(jobs).where(and(
    eq(jobs.jobId,id.jobId), eq(jobs.tgId,id.tgId), eq(jobs.conversationId,id.conversationId), eq(jobs.status,"waiting_question"),
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id=${jobs.conversationId} AND c.tg_id=${jobs.tgId} AND c.deleting_at IS NULL AND c.history_version=${jobs.historyVersion})`,
    sql`EXISTS (SELECT 1 FROM messages m WHERE m.id=${jobs.inputMessageId} AND m.tg_id=${jobs.tgId} AND m.conversation_id=${jobs.conversationId} AND m.role='user')`)).get();
  if (!row?.attemptId || row.question?.state !== "answered" || !row.question.nonce || !Array.isArray(row.question.answers)) return { checked: false };
  let accepted = false;
  try { const result = await send({...id, attemptId:row.attemptId, nonce:row.question.nonce, answers:row.question.answers}); accepted = result?.ok === true; } catch (_) {}
  // Ответ хранится до первого progress. После потери ACK восстановление
  // телефона берёт те же сохранённые ответы, не создавая новую попытку.
  await db.update(jobs).set({updatedAt:new Date()}).where(and(eq(jobs.jobId,id.jobId),eq(jobs.tgId,id.tgId),
    eq(jobs.conversationId,id.conversationId),eq(jobs.attemptId,row.attemptId),eq(jobs.status,"waiting_question"),
    sql`json_extract(${jobs.question}, '$.nonce') = ${row.question.nonce}`,
    sql`json_extract(${jobs.question}, '$.state') = ${"answered"}`)).run();
  return { checked: true, accepted };
}
export const RECOVER_STOP_CANCEL_SQL = `UPDATE job_attempts SET state='cancel_pending', updated_at=:now
  WHERE state='reserved' AND EXISTS (SELECT 1 FROM jobs j WHERE j.attempt_id=job_attempts.attempt_id
    AND j.job_id=job_attempts.job_id AND j.tg_id=job_attempts.tg_id AND j.conversation_id=job_attempts.conversation_id
    AND j.status='stopped')`;
export async function recoverStoppedCancellation(now = Date.now()) {
  await db.run(RECOVER_STOP_CANCEL_SQL, {":now":now});
}

export async function recoverStoppedProjection() {
  const rows = await db.all(sql`SELECT j.job_id AS jobId, j.tg_id AS tgId, j.conversation_id AS conversationId,
    j.input_snapshot AS inputSnapshot, j.result AS result, j.question AS question, j.created_at AS createdAt
    FROM jobs j JOIN turns t ON t.turn_id=j.turn_id AND t.tg_id=j.tg_id AND t.conversation_id=j.conversation_id
    WHERE j.status='stopped' AND (t.status != 'stopped' OR
      (length(trim(coalesce(j.answer_text,''))) > 0 AND t.answer_message_id IS NULL))
    ORDER BY j.updated_at LIMIT 20`);
  for (const row of rows) {
    const params={":jobId":row.jobId, ":tgId":row.tgId, ":conversationId":row.conversationId, ":now":Date.now(),
      ":meta":JSON.stringify(stoppedMeta(row))};
    await db.run(SAVE_STOPPED_SQL, params); await db.run(PROJECT_STOPPED_SQL, params);
  }
}
