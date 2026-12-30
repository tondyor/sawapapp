import { db } from "sdk";
import { and, eq, sql } from "sdk/db";
import { jobs, jobAttempts, messages } from "../schema.js";
import { sendCancel } from "./relay.js";
import { touchConversation } from "./conversationActivity.js";
import { buildMeta } from "./chat.js";

export const STOP_JOB_SQL = `UPDATE jobs SET status=CASE WHEN status='preparing' AND coalesce(json_extract(input_snapshot,'$.waitingCapacity'),0)<>1 THEN status ELSE 'stopped' END,
  stop_requested=1, question=NULL, updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId
    AND status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')`;
export const SAVE_STOPPED_SQL = `INSERT INTO messages(tg_id,conversation_id,role,content,meta,job_id,created_at)
  SELECT j.tg_id,j.conversation_id,'assistant',j.answer_text,:meta,j.job_id,:now
  FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='stopped'
    AND length(trim(coalesce(j.answer_text,'')))>0 AND c.deleting_at IS NULL AND c.history_version=j.history_version
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id=j.input_message_id AND m.tg_id=j.tg_id
      AND m.conversation_id=j.conversation_id AND m.role='user')
  ON CONFLICT(job_id,role) DO NOTHING`;

// Метаданные остановленного задания: частичный ответ хранит модель, уровень,
// размышления и вопросы (если успела спросить) — как трасса старого потока.
// Поля json приходят и объектом (builder), и строкой (сырые выборки) — парсим.
function asObj(v) {
  if (v && typeof v === "object") return v;
  if (typeof v === "string") { try { return JSON.parse(v); } catch (_) { return null; } }
  return null;
}
export function stoppedMeta(job) {
  const payload = asObj(job.inputSnapshot)?.payload ?? null;
  const result = asObj(job.result);
  const question = asObj(job.question);
  return buildMeta({
    started: job.createdAt ? new Date(job.createdAt).getTime() : null,
    model: payload?.model ?? null,
    reasoningEffort: payload?.opts?.reasoningEffort ?? null,
    thinking: typeof result?.thinking === "string" ? result.thinking : null,
    error: "Ход остановлен.",
    ask: question && Array.isArray(question.questions) && question.questions.length ? question : null,
    trace: "stopped",
  });
}
export const PROJECT_STOPPED_SQL = `UPDATE turns SET status='stopped',updated_at=:now,
  answer_text=(SELECT j.answer_text FROM jobs j WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId),
  answer_message_id=(SELECT m.id FROM messages m WHERE m.job_id=:jobId AND m.tg_id=:tgId
    AND m.conversation_id=:conversationId AND m.role='assistant')
  WHERE tg_id=:tgId AND conversation_id=:conversationId AND turn_id=(SELECT j.turn_id FROM jobs j
    WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='stopped')`;

export async function stopJob({ turnId, tgId }) {
  const job = await db.select().from(jobs).where(and(eq(jobs.turnId, turnId), eq(jobs.tgId, tgId),
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id=${jobs.conversationId} AND c.tg_id=${jobs.tgId} AND c.deleting_at IS NULL)`)).get();
  if (!job) return null;
  const params = { ":jobId": job.jobId, ":tgId": tgId, ":conversationId": job.conversationId, ":now": Date.now() };
  await db.run(STOP_JOB_SQL, params);
  const current = await db.select().from(jobs).where(and(eq(jobs.jobId, job.jobId), eq(jobs.tgId, tgId),
    eq(jobs.conversationId, job.conversationId))).get();
  if (current?.status === "preparing" && current.stopRequested) return { status:"generating", stopPending:true };
  if (!current || current.status !== "stopped") return { status: current?.status ?? "stopped" };
  await db.run(SAVE_STOPPED_SQL, { ...params, ":meta": JSON.stringify(stoppedMeta(job)) });
  await db.run(PROJECT_STOPPED_SQL, params);
  if (current.answerText) { try { await touchConversation({ tgId, conversationId: current.conversationId, content: current.answerText }); } catch (_) {} }
  if (current.attemptId) {
    const owner = and(eq(jobAttempts.attemptId, current.attemptId), eq(jobAttempts.jobId, current.jobId),
      eq(jobAttempts.tgId, tgId), eq(jobAttempts.conversationId, current.conversationId));
    await db.update(jobAttempts).set({ state:"cancel_pending", updatedAt:new Date() }).where(owner).run();
    if (await sendCancel({ jobId:current.jobId, attemptId:current.attemptId })) {
      await db.update(jobAttempts).set({ state:"deleted", jobId:null, tgId:null, conversationId:null, updatedAt:new Date() })
        .where(and(owner, eq(jobAttempts.state,"cancel_pending"))).run();
    }
  }
  const saved = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.jobId, current.jobId),
    eq(messages.role, "assistant"), eq(messages.tgId, tgId), eq(messages.conversationId, current.conversationId))).get();
  return { status:"stopped", saved:Boolean(saved) };
}
