import { db } from "sdk";
import { and, desc, eq, notInArray } from "sdk/db";
import { turns, jobs } from "../schema.js";
import { stopTurn } from "../lib/agent/turn.js";
import { draftIdFor } from "../lib/chatDraft.js";
export async function handleStoppedGeneration(update, stop = stopTurn) {
  const stopped = update?.stopped_message_generation ?? update;
  if (!stopped) return;
  const chatId = Number(stopped?.chat?.id ?? 0);
  if (!chatId) return;
  const tgId = chatId;
  const draftId = Number(stopped?.draft_id ?? 0);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return;
  const rows = await db
    .select()
    .from(turns)
    .where(and(eq(turns.tgId, tgId), notInArray(turns.status, ["done", "error", "stopped"])))
    .orderBy(desc(turns.createdAt))
    .all();
  const matchingJobs = await db.select().from(jobs).where(and(eq(jobs.tgId, tgId), eq(jobs.draftId, draftId),
    notInArray(jobs.status, ["done", "error", "stopped"]))).all();
  const ids = new Set(rows.filter((row) => draftIdFor(row.turnId) === draftId).map((row) => row.turnId));
  for (const job of matchingJobs) ids.add(job.turnId);
  // Не угадываем при коллизии или когда активный ход не найден.
  if (ids.size !== 1) return;
  const turnId = [...ids][0];
  try {
    await stop({ turnId, tgId });
  } catch (_) {}
}
export default async function (update) {
  return handleStoppedGeneration(update, stopTurn);
}
