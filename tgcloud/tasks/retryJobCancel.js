import { db } from "sdk";
import { and, eq } from "sdk/db";
import { jobAttempts } from "../schema.js";
import { sendCancel } from "../lib/relay.js";

// Один сетевой вызов за запуск: изолят может прерываться после ~30 секунд.
// Отсутствие ответа оставляет запись для следующего запуска расписания.
export async function retryPendingJobCancel(cancel = sendCancel) {
  const row = await db.select().from(jobAttempts)
    .where(eq(jobAttempts.state, "cancel_pending"))
    .orderBy(jobAttempts.updatedAt).limit(1).get();
  if (!row?.jobId || !row?.attemptId) return;
  if (!await cancel({ jobId: row.jobId, attemptId: row.attemptId })) return;
  await db.update(jobAttempts).set({ jobId: null, tgId: null, conversationId: null,
    state: "deleted", updatedAt: new Date() }).where(and(
      eq(jobAttempts.attemptId, row.attemptId), eq(jobAttempts.jobId, row.jobId),
      eq(jobAttempts.state, "cancel_pending"))).run();
}
export default async function retryJobCancel(_input, _ctx) {
  await retryPendingJobCancel(sendCancel);
}
