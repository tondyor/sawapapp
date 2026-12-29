import { db, api } from "sdk";
import { and, eq, sql } from "sdk/db";
import { jobs, jobDeliveries } from "../schema.js";
import { stripDiagramBlocks } from "./chatDraft.js";

export const CLAIM_DELIVERY_SQL = `UPDATE job_deliveries SET state='sending', attempts=attempts+1, updated_at=:now
  WHERE delivery_id=:deliveryId AND job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId
    AND state='pending' AND (next_attempt_at IS NULL OR next_attempt_at <= :now)
    AND EXISTS (SELECT 1 FROM jobs j WHERE j.job_id=job_deliveries.job_id AND j.tg_id=job_deliveries.tg_id
      AND j.conversation_id=job_deliveries.conversation_id AND j.status='done')`;

export async function sendDeliveryMessage({ tgId, text, rich = args => api.sendRichMessage(args), plain = args => api.sendMessage(args) }) {
  const safe = stripDiagramBlocks(text);
  try { return await rich({ chat_id: tgId, rich_message: { markdown: safe.slice(0, 32000) } }); }
  catch (error) {
    const code = Number(error?.error_code ?? error?.code);
    const description = String(error?.description ?? error?.message ?? "");
    if (code !== 400 || !/(?:can't|cannot|failed to) parse (?:entities|message|markdown)/i.test(description)) throw error;
    return plain({ chat_id: tgId, text: safe.slice(0, 4095) });
  }
}

// Внешний вызов не идемпотентен. Все исключения после начала отправки и
// прерванный обработчик фиксируются как неопределённый результат, без повтора.
export async function deliverJob({ send = sendDeliveryMessage } = {}) {
  const delivery = await db.select().from(jobDeliveries).where(and(eq(jobDeliveries.state, "pending"), sql`(${jobDeliveries.nextAttemptAt} IS NULL OR ${jobDeliveries.nextAttemptAt} <= ${Date.now()})`,
    sql`EXISTS (SELECT 1 FROM jobs j WHERE j.job_id=${jobDeliveries.jobId} AND j.tg_id=${jobDeliveries.tgId} AND j.conversation_id=${jobDeliveries.conversationId} AND j.status='done')`)).orderBy(jobDeliveries.updatedAt).limit(1).get();
  if (!delivery) return { sent: false };
  const owner = and(eq(jobDeliveries.deliveryId, delivery.deliveryId), eq(jobDeliveries.jobId, delivery.jobId),
    eq(jobDeliveries.tgId, delivery.tgId), eq(jobDeliveries.conversationId, delivery.conversationId));
  const claim = await db.run(CLAIM_DELIVERY_SQL, { ":deliveryId": delivery.deliveryId, ":jobId": delivery.jobId,
    ":tgId": delivery.tgId, ":conversationId": delivery.conversationId, ":now": Date.now() });
  if (Number(claim?.rowsAffected) !== 1) return { sent: false };
  const row = await db.select({ answerText: jobs.answerText }).from(jobs).where(and(eq(jobs.jobId, delivery.jobId),
    eq(jobs.tgId, delivery.tgId), eq(jobs.conversationId, delivery.conversationId), eq(jobs.status, "done"),
    sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id = ${jobs.conversationId} AND c.tg_id = ${jobs.tgId} AND c.deleting_at IS NULL)`,
    sql`EXISTS (SELECT 1 FROM messages m WHERE m.id = ${jobs.answerMessageId} AND m.tg_id = ${jobs.tgId} AND m.conversation_id = ${jobs.conversationId} AND m.role = 'assistant' AND m.job_id = ${jobs.jobId})`)).get();
  if (!row) {
    await db.update(jobDeliveries).set({ state: "cancelled", updatedAt: new Date() }).where(and(owner, eq(jobDeliveries.state, "sending"))).run();
    return { sent: false };
  }
  try {
    const result = await send({ tgId: delivery.tgId, text: row.answerText });
    await db.update(jobDeliveries).set({ state: "sent", sentMessageId: result?.message_id ?? null, updatedAt: new Date() }).where(and(owner, eq(jobDeliveries.state, "sending"))).run();
    return { sent: true };
  } catch (error) {
    // Только явный отказ API с 429 доказывает, что сообщение не принято.
    const code = Number(error?.error_code ?? error?.code);
    const retry = Number(error?.parameters?.retry_after);
    if (code === 429 && Number.isFinite(retry) && retry > 0) {
      await db.update(jobDeliveries).set({ state: "pending", nextAttemptAt: new Date(Date.now() + Math.ceil(retry * 1000)), updatedAt: new Date() }).where(and(owner, eq(jobDeliveries.state, "sending"))).run();
      return { sent: false, retryAfter: retry };
    }
    await db.update(jobDeliveries).set({ state: "uncertain", updatedAt: new Date() }).where(and(owner, eq(jobDeliveries.state, "sending"))).run();
    return { sent: false, uncertain: true };
  }
}
export async function markInterruptedDeliveries(now = Date.now()) {
  // Изолятор завершается до истечения минуты; свежий вызов ещё может идти.
  return db.run(`UPDATE job_deliveries SET state='uncertain', updated_at=:now
    WHERE state='sending' AND updated_at < :cutoff`, { ":now": now, ":cutoff": now - 120000 });
}
