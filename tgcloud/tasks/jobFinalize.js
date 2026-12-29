import { db } from "sdk";
import { sql } from "sdk/db";
import { finalizeJob } from "../lib/jobFinalize.js";
export default async function () {
  // Повторяем незавершённые финалы и проекции после сбоя между операторами.
  const rows = await db.all(sql`SELECT j.job_id AS jobId, j.tg_id AS tgId, j.conversation_id AS conversationId
    FROM jobs j LEFT JOIN turns t ON t.turn_id=j.turn_id AND t.tg_id=j.tg_id AND t.conversation_id=j.conversation_id
    WHERE j.status IN ('result_ready','finalizing') OR
      (j.status='done' AND (t.status != 'done' OR t.answer_message_id IS NOT j.answer_message_id)) OR
      (j.status='error' AND t.status != 'error')
    ORDER BY j.updated_at LIMIT 20`);
  for (const row of rows) await finalizeJob(row);
  return { processed: rows.length };
}
