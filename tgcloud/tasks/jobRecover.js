import { renewPullLeases, recoverAttempts, expireQuestions, recoverAnsweredQuestion, recoverStoppedCancellation, recoverStoppedProjection } from "../lib/jobRecovery.js";
import { markInterruptedDeliveries } from "../lib/jobDelivery.js";
import { retryPendingJobCancel } from "./retryJobCancel.js";
import { db } from "sdk";
import { and, eq, sql } from "sdk/db";
import { jobs, settings } from "../schema.js";
import { resumePreparingJob } from "../lib/jobPrepare.js";
import { promoteWaitingJob } from "../lib/jobReservation.js";
import { recoverLegacyTurn } from "../lib/agent/turn.js";
export default async function () {
  // До любых операций, которые могут зависнуть или завершиться ошибкой.
  await renewPullLeases();
  // После обрыва доводим запись входа до конца, затем продвигаем одну
  // ожидающую заявку при освободившейся квоте.
  const waiting = await db.select({jobId:jobs.jobId,tgId:jobs.tgId,conversationId:jobs.conversationId,
    inputMessageId:jobs.inputMessageId}).from(jobs).where(and(eq(jobs.status,"preparing"),
      sql`coalesce(json_extract(${jobs.inputSnapshot}, '$.waitingCapacity'),0)=1`))
    .orderBy(jobs.updatedAt).limit(8).all();
  let capacity = 1;
  try {
    const row = await db.select().from(settings).where(eq(settings.key,"PHONE_CAPACITY")).get();
    capacity = JSON.parse(row?.value ?? "{}").freeSlots;
  } catch (_) {}
  let promotedOne = false;
  for (const item of waiting) {
    try {
      if (!item.inputMessageId) await resumePreparingJob(item);
      if (!promotedOne) {
        const result = await promoteWaitingJob({ ...item, capacity });
        if (Number(result?.rowsAffected) === 1) {
          promotedOne = true;
          await resumePreparingJob(item);
          continue;
        }
      }
      await db.update(jobs).set({updatedAt:new Date()}).where(and(eq(jobs.jobId,item.jobId),
        eq(jobs.tgId,item.tgId),eq(jobs.conversationId,item.conversationId),eq(jobs.status,"preparing"),
        sql`coalesce(json_extract(${jobs.inputSnapshot}, '$.waitingCapacity'),0)=1`)).run();
    } catch (_) {}
  }
  const preparing = await db.select({jobId:jobs.jobId,tgId:jobs.tgId,conversationId:jobs.conversationId})
    .from(jobs).where(and(eq(jobs.status,"preparing"),
      sql`coalesce(json_extract(${jobs.inputSnapshot}, '$.waitingCapacity'),0)<>1`)).orderBy(jobs.updatedAt).limit(1).get();
  if (preparing) { try { await resumePreparingJob(preparing); } catch (_) {} }
  await expireQuestions();
  await recoverStoppedCancellation();
  await recoverStoppedProjection();
  await markInterruptedDeliveries();
  await retryPendingJobCancel();
  await recoverAnsweredQuestion();
  try { await recoverLegacyTurn(); } catch (_) {}
  return recoverAttempts();
}
