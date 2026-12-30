import { db } from "sdk";
import { and, eq } from "sdk/db";
import { jobs } from "../schema.js";
import { draftIdFor } from "./chatDraft.js";
import { humanizeResultError } from "./agentErrors.js";
import { buildMeta } from "./chat.js";
import { touchConversation } from "./conversationActivity.js";

// Сообщение вставляется только для актуальной версии своего диалога.
// Уникальная пара messages.job_id/role позволяет повторить незавершённую
// финализацию после сбоя между вставкой и связыванием с заданием.
export const INSERT_FINAL_SQL = `INSERT INTO messages
  (tg_id, conversation_id, role, content, meta, job_id, created_at)
  SELECT j.tg_id, j.conversation_id, 'assistant', j.answer_text, :meta, j.job_id, :now
  FROM jobs j JOIN conversations c ON c.id = j.conversation_id AND c.tg_id = j.tg_id
  WHERE j.job_id = :jobId AND j.tg_id = :tgId AND j.conversation_id = :conversationId
    AND j.status = 'result_ready' AND j.error IS NULL AND length(trim(j.answer_text)) > 0
    AND c.deleting_at IS NULL AND c.history_version = j.history_version
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id = j.input_message_id
      AND m.tg_id = j.tg_id AND m.conversation_id = j.conversation_id AND m.role = 'user')
  ON CONFLICT(job_id, role) DO NOTHING`;

export const LINK_FINAL_SQL = `UPDATE jobs SET
  answer_message_id = (SELECT m.id FROM messages m WHERE m.job_id = jobs.job_id
    AND m.tg_id = jobs.tg_id AND m.conversation_id = jobs.conversation_id AND m.role = 'assistant'),
  status = 'done', question = NULL, updated_at = :now
  WHERE job_id = :jobId AND tg_id = :tgId AND conversation_id = :conversationId
    AND status = 'result_ready' AND error IS NULL
    AND EXISTS (SELECT 1 FROM messages m WHERE m.job_id = jobs.job_id
      AND m.tg_id = jobs.tg_id AND m.conversation_id = jobs.conversation_id AND m.role = 'assistant')
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = jobs.conversation_id
      AND c.tg_id = jobs.tg_id AND c.deleting_at IS NULL AND c.history_version = jobs.history_version)
    AND (coalesce(json_extract(jobs.request_snapshot, '$.delivery'), '') <> 'telegram'
      OR EXISTS (SELECT 1 FROM job_deliveries d WHERE d.job_id = jobs.job_id
        AND d.tg_id = jobs.tg_id AND d.conversation_id = jobs.conversation_id))`;

export const ENSURE_DELIVERY_SQL = `INSERT INTO job_deliveries
  (delivery_id, job_id, tg_id, conversation_id, draft_id, state, attempts, updated_at)
  SELECT j.job_id, j.job_id, j.tg_id, j.conversation_id, :draftId, 'pending', 0, :now
  FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId
    AND j.status IN ('result_ready','done') AND j.error IS NULL
    AND json_extract(j.request_snapshot, '$.delivery')='telegram' AND c.deleting_at IS NULL
    AND c.history_version=j.history_version
    AND EXISTS (SELECT 1 FROM messages m WHERE m.job_id=j.job_id AND m.role='assistant'
      AND m.tg_id=j.tg_id AND m.conversation_id=j.conversation_id)
  ON CONFLICT(job_id) DO NOTHING`;

export const PROJECT_DONE_SQL = `UPDATE turns SET status='done', answer_done=1,
  answer_message_id=(SELECT j.answer_message_id FROM jobs j WHERE j.job_id=:jobId
    AND j.tg_id=:tgId AND j.conversation_id=:conversationId),
  answer_text=(SELECT j.answer_text FROM jobs j WHERE j.job_id=:jobId
    AND j.tg_id=:tgId AND j.conversation_id=:conversationId), updated_at=:now
  WHERE tg_id=:tgId AND conversation_id=:conversationId AND turn_id=(SELECT j.turn_id FROM jobs j
    WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='done')`;

export const MARK_FAILURE_SQL = `UPDATE jobs SET status='error', question=NULL, updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId
    AND status='result_ready' AND error IS NOT NULL`;

// Пустой ответ — завершённый результат без содержимого: повторно генерацию
// не запускаем, ход закрывается честной ошибкой, пустое сообщение не пишется.
export const EMPTY_ANSWER_SQL = `UPDATE jobs SET error='EMPTY_ANSWER', updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId
    AND status='result_ready' AND error IS NULL AND length(trim(coalesce(answer_text,'')))=0`;

export const PROJECT_FAILURE_SQL = `UPDATE turns SET status='error',
  error=:humanError,
  answer_text=(SELECT j.answer_text FROM jobs j WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId),
  updated_at=:now WHERE tg_id=:tgId AND conversation_id=:conversationId
  AND turn_id=(SELECT j.turn_id FROM jobs j WHERE j.job_id=:jobId AND j.tg_id=:tgId
    AND j.conversation_id=:conversationId AND j.status='error')`;

// Трасса ошибочного хода: частичный текст, размышления и вопросы модели
// сохраняются сообщением в ленту (как saveTurnTrace старого потока).
// Пишется только при наличии содержимого — проверяет вызывающий код,
// вставка идемпотентна по уникальной паре job_id/role.
export const TRACE_FAILURE_SQL = `INSERT INTO messages(tg_id,conversation_id,role,content,meta,job_id,created_at)
  SELECT j.tg_id, j.conversation_id, 'assistant', trim(coalesce(j.answer_text,'')), :meta, j.job_id, :now
  FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='error'
    AND c.deleting_at IS NULL AND c.history_version=j.history_version
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id=j.input_message_id AND m.tg_id=j.tg_id
      AND m.conversation_id=j.conversation_id AND m.role='user')
  ON CONFLICT(job_id,role) DO NOTHING`;

export const LINK_TRACE_SQL = `UPDATE turns SET answer_message_id=(SELECT m.id FROM messages m
    WHERE m.job_id=:jobId AND m.tg_id=:tgId AND m.conversation_id=:conversationId AND m.role='assistant'),
  updated_at=:now
  WHERE tg_id=:tgId AND conversation_id=:conversationId
    AND turn_id=(SELECT j.turn_id FROM jobs j WHERE j.job_id=:jobId AND j.tg_id=:tgId
      AND j.conversation_id=:conversationId AND j.status='error')`;

export async function finalizeJob({ jobId, tgId, conversationId, meta = null }) {
  if (typeof jobId !== "string" || !jobId || !Number.isSafeInteger(tgId) || tgId <= 0 ||
      !Number.isSafeInteger(conversationId) || conversationId <= 0) throw new Error("Некорректное задание");
  const params = { ":jobId": jobId, ":tgId": tgId, ":conversationId": conversationId, ":now": Date.now() };
  const job = await db.select().from(jobs).where(and(eq(jobs.jobId, jobId), eq(jobs.tgId, tgId),
    eq(jobs.conversationId, conversationId))).get();
  if (!job) return { linked: false };
  await db.run(EMPTY_ANSWER_SQL, params);
  await db.run(MARK_FAILURE_SQL, params);
  await db.run(PROJECT_FAILURE_SQL, { ...params, ":humanError": humanizeResultError(job.error) });
  // Трасса ошибки: частичный текст, размышления и вопросы — в ленту.
  // Состояние ошибки перечитывается ПОСЛЕ EMPTY_ANSWER/MARK_FAILURE: у
  // «финала с thinking, но без текста» ошибка появляется именно здесь,
  // и размышления должны уйти в трассу, а не быть выброшены.
  const failed = job.error || job.status === "error"
    ? job
    : await db.select().from(jobs).where(and(eq(jobs.jobId, jobId), eq(jobs.tgId, tgId),
        eq(jobs.conversationId, conversationId))).get();
  if (failed?.error && ["result_ready", "error"].includes(failed.status)) {
    const partial = String(failed.answerText ?? "").trim();
    const traceThinking = typeof failed.result?.thinking === "string" ? failed.result.thinking.trim() : "";
    const traceAsk = failed.question && Array.isArray(failed.question.questions) && failed.question.questions.length
      ? failed.question : null;
    if (partial || traceThinking || traceAsk) {
      const payload = failed.inputSnapshot && typeof failed.inputSnapshot === "object" ? failed.inputSnapshot.payload ?? null : null;
      const traceMeta = buildMeta({
        started: failed.createdAt ? new Date(failed.createdAt).getTime() : null,
        model: payload?.model ?? null,
        reasoningEffort: payload?.opts?.reasoningEffort ?? null,
        thinking: traceThinking || null,
        error: humanizeResultError(failed.error),
        ask: traceAsk,
        trace: "error",
      });
      await db.run(TRACE_FAILURE_SQL, { ...params, ":meta": JSON.stringify(traceMeta) });
      await db.run(LINK_TRACE_SQL, params);
      if (partial) { try { await touchConversation({ tgId, conversationId, content: partial }); } catch (_) {} }
    }
  }
  const thinking = typeof job.result?.thinking === "string" ? job.result.thinking : null;
  const finalMeta = meta == null
    ? buildMeta({
        started: job.createdAt ? new Date(job.createdAt).getTime() : null,
        model: job.inputSnapshot?.payload?.model ?? null,
        usage: job.result?.usage ?? null,
        reasoningEffort: job.inputSnapshot?.payload?.opts?.reasoningEffort ?? null,
        thinking,
        ask: job.result?.ask ?? null,
      })
    : (thinking ? { ...meta, thinking: buildMeta({ thinking }).thinking } : meta);
  await db.run(INSERT_FINAL_SQL, { ...params, ":meta": finalMeta == null ? null : JSON.stringify(finalMeta) });
  // Активность диалога двигает и финальный ответ (как appendMessage в старом потоке).
  if (job.answerText) { try { await touchConversation({ tgId, conversationId, content: job.answerText }); } catch (_) {} }
  await db.run(ENSURE_DELIVERY_SQL, { ...params, ":draftId": draftIdFor(job.turnId) });
  const linked = await db.run(LINK_FINAL_SQL, params);
  await db.run(PROJECT_DONE_SQL, params);
  return { linked: Number(linked?.rowsAffected ?? 0) === 1 };
}
