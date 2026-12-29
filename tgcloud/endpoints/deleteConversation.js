import { db, EndpointError } from "sdk";
import { eq, and } from "sdk/db";
import { conversations, messages, turns, jobs, jobAttempts, jobDeliveries } from "../schema.js";
import { deleteFilesForMessages } from "../lib/chat.js";
import { sendCancel } from "../lib/relay.js";

const TERMINAL = ["done", "error", "stopped"];

export default async function (input, ctx) {
  const tgId = ctx.initData.user.id;
  const convId = Number(input?.conversationId);
  if (!convId) throw new EndpointError("Не указан диалог", { code: "BAD_INPUT" });
  // Повтор вызова продолжает очистку после обрыва.
  const conv = await db.select().from(conversations)
    .where(and(eq(conversations.id, convId), eq(conversations.tgId, tgId))).get();
  if (!conv) throw new EndpointError("Диалог не найден", { code: "NOT_FOUND" });
  if (!conv.deletingAt) {
    await db.update(conversations).set({ deletingAt: new Date(), historyVersion: (Number(conv.historyVersion) || 0) + 1 })
      .where(and(eq(conversations.id, convId), eq(conversations.tgId, tgId)));
  }
  const activeJobs = await db.select({ jobId: jobs.jobId, status: jobs.status, attemptId: jobs.attemptId }).from(jobs)
    .where(and(eq(jobs.conversationId, convId), eq(jobs.tgId, tgId))).all();
  for (const job of activeJobs) {
    if (!TERMINAL.includes(job.status)) {
      await db.update(jobs).set({ status: "stopped", updatedAt: new Date() })
        .where(and(eq(jobs.jobId, job.jobId), eq(jobs.conversationId, convId), eq(jobs.tgId, tgId), eq(jobs.status, job.status)));
    }
  }
  const turnRows = await db.select({ turnId: turns.turnId, status: turns.status, llmCtx: turns.llmCtx })
    .from(turns).where(and(eq(turns.conversationId, convId), eq(turns.tgId, tgId))).all();
  for (const t of turnRows) {
    if (!TERMINAL.includes(t.status)) {
      await db.update(turns).set({ status: "stopped", updatedAt: new Date() })
        .where(and(eq(turns.turnId, t.turnId), eq(turns.conversationId, convId), eq(turns.tgId, tgId), eq(turns.status, t.status)));
    }
  }
  await db.delete(jobDeliveries).where(and(eq(jobDeliveries.conversationId, convId), eq(jobDeliveries.tgId, tgId)));
  const attemptRows = await db.select({ attemptId: jobAttempts.attemptId, jobId: jobAttempts.jobId })
    .from(jobAttempts).where(and(eq(jobAttempts.conversationId, convId), eq(jobAttempts.tgId, tgId))).all();
  const pending = [];
  for (const attempt of attemptRows) {
    const active = activeJobs.find(job => job.jobId === attempt.jobId && job.attemptId === attempt.attemptId);
    const state = active ? "cancel_pending" : "deleted";
    await db.update(jobAttempts).set({ jobId: active ? attempt.jobId : null, tgId: null, conversationId: null, state })
      .where(and(eq(jobAttempts.attemptId, attempt.attemptId), eq(jobAttempts.conversationId, convId), eq(jobAttempts.tgId, tgId)));
    if (active) pending.push({ jobId: attempt.jobId, attemptId: attempt.attemptId });
  }
  await db.delete(jobs).where(and(eq(jobs.conversationId, convId), eq(jobs.tgId, tgId)));
  await db.delete(turns).where(and(eq(turns.conversationId, convId), eq(turns.tgId, tgId)));
  const rows = await db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.conversationId, convId), eq(messages.tgId, tgId))).all();
  await deleteFilesForMessages(rows.map((m) => m.id), tgId);
  await db.delete(messages).where(and(eq(messages.conversationId, convId), eq(messages.tgId, tgId)));
  await db.delete(conversations).where(and(eq(conversations.id, convId), eq(conversations.tgId, tgId)));
  // Сетевой вызов выполняется только после завершения очистки БД.
  await Promise.all([
    ...turnRows.filter(t => !TERMINAL.includes(t.status)).map(t => sendCancel(t.turnId, t.llmCtx?.nonce)),
    ...pending.map(async attempt => {
      if (await sendCancel(attempt)) {
        await db.update(jobAttempts).set({ jobId: null, state: "deleted" })
          .where(and(eq(jobAttempts.attemptId, attempt.attemptId), eq(jobAttempts.jobId, attempt.jobId), eq(jobAttempts.state, "cancel_pending")));
      }
    }),
  ]);
  return { ok: true, conversationId: convId };
}
