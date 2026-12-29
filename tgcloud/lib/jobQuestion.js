import { db, tasks } from "sdk";
import { and, eq, sql } from "sdk/db";
import { jobs } from "../schema.js";

export const ANSWER_QUESTION_SQL = `UPDATE jobs SET
  question=json_set(question,'$.state','answered','$.answers',json(:answers),'$.answeredAt',:now), updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId AND attempt_id=:attemptId
    AND status='waiting_question' AND json_extract(question,'$.state')='asked'
    AND json_extract(question,'$.nonce')=:nonce
    AND CAST(json_extract(question,'$.storedAt') AS INTEGER)>:cutoff
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=jobs.conversation_id AND c.tg_id=jobs.tg_id AND c.deleting_at IS NULL)`;

export async function findJobQuestion(turnId, tgId) {
  return db.select().from(jobs).where(and(eq(jobs.turnId, turnId), eq(jobs.tgId, tgId),
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id=${jobs.conversationId} AND c.tg_id=${jobs.tgId} AND c.deleting_at IS NULL)`)).get();
}

export async function saveJobAnswer({ job, tgId, nonce, answers }) {
  if (!job || job.tgId !== tgId || !job.attemptId || typeof nonce !== "string" || !nonce || !Array.isArray(answers))
    return { ok:false, stale:true };
  const now = Date.now();
  const result = await db.run(ANSWER_QUESTION_SQL, { ":jobId":job.jobId, ":tgId":tgId,
    ":conversationId":job.conversationId, ":attemptId":job.attemptId, ":nonce":nonce,
    ":answers":JSON.stringify(answers), ":now":now, ":cutoff":now - 600000 });
  if (Number(result?.rowsAffected) === 1) {
    try { await tasks.enqueue("jobRecover", {}); } catch (_) {}
    return { ok:true, status:"answered" };
  }
  const fresh = await db.select().from(jobs).where(and(eq(jobs.jobId, job.jobId), eq(jobs.tgId, tgId),
    eq(jobs.conversationId, job.conversationId))).get();
  if (fresh?.status === "waiting_question" && fresh.attemptId === job.attemptId &&
      fresh.question?.state === "answered" && fresh.question?.nonce === nonce &&
      JSON.stringify(fresh.question?.answers) === JSON.stringify(answers)) return { ok:true, status:"answered" };
  return { ok:false, stale:true, status:fresh?.status ?? "stopped" };
}
