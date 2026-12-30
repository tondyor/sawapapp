import { renewPullLeases, recoverAttempts, expireQuestions, recoverAnsweredQuestion, recoverStoppedCancellation, recoverStoppedProjection } from "../lib/jobRecovery.js";
import { markInterruptedDeliveries } from "../lib/jobDelivery.js";
import { retryPendingJobCancel } from "./retryJobCancel.js";
import { db } from "sdk";
import { eq } from "sdk/db";
import { jobs } from "../schema.js";
import { resumePreparingJob } from "../lib/jobPrepare.js";
import { recoverLegacyTurn } from "../lib/agent/turn.js";
export default async function () {
  // До любых операций, которые могут зависнуть или завершиться ошибкой.
  await renewPullLeases();
  const preparing = await db.select({jobId:jobs.jobId,tgId:jobs.tgId,conversationId:jobs.conversationId})
    .from(jobs).where(eq(jobs.status,"preparing")).orderBy(jobs.updatedAt).limit(1).get();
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
