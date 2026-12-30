import { db, tasks } from "sdk";
import { and, eq, inArray, table, text, integer, json, sql } from "sdk/db";

// Самодостаточный исходник для manage/run: карта sources включает его как
// endpoints/jobIngest. Объявлены только действительно используемые колонки.
const jobs = table("jobs", {
  jobId: text("job_id").primaryKey(),
  tgId: integer("tg_id"), conversationId: integer("conversation_id"),
  attemptId: text("attempt_id"), eventSeq: integer("event_seq"),
  finalReserveBytes: integer("final_reserve_bytes"),
  status: text("status"), answerText: text("answer_text"),
  result: json("result"), question: json("question"), error: text("error"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});
const conversations = table("conversations", {
  id: integer("id").primaryKey(), tgId: integer("tg_id"),
  deletingAt: integer("deleting_at", { mode: "timestamp_ms" }),
});

// seq хранится вместе с данными одним UPDATE: подтверждение возможно только
// после успешной записи. Пропущенные события остаются на телефоне до повтора.
export default async function ingestJobEvents(input) {
  const acknowledged = [];
  const discarded = [];
  let terminalStored = false;
  const events = Array.isArray(input?.events) ? input.events : [];
  for (const event of events) {
    const id = typeof event?.eventId === "string" ? event.eventId : "";
    const seq = event?.seq;
    const valid = typeof event?.jobId === "string" && event.jobId.length > 0 &&
      typeof event?.attemptId === "string" && event.attemptId.length > 0 &&
      Number.isSafeInteger(event.tgId) && event.tgId > 0 &&
      Number.isSafeInteger(event.conversationId) && event.conversationId > 0 &&
      Number.isSafeInteger(seq) && seq > 0 && id === `${event.attemptId}:${seq}`;
    if (!valid) { if (id) discarded.push(id); continue; }
    const owner = and(eq(jobs.jobId, event.jobId), eq(jobs.tgId, event.tgId),
      eq(jobs.conversationId, event.conversationId));
    const row = await db.select().from(jobs).where(owner).get();
    if (!row || row.attemptId !== event.attemptId) { discarded.push(id); continue; }
    const conversation = await db.select().from(conversations).where(and(
      eq(conversations.id, event.conversationId), eq(conversations.tgId, event.tgId))).get();
    if (!conversation || conversation.deletingAt != null) { discarded.push(id); continue; }
    if (seq <= Number(row.eventSeq || 0)) { acknowledged.push(id); continue; }
    if (seq !== Number(row.eventSeq || 0) + 1) continue;
    if (!["dispatching", "running", "waiting_question"].includes(row.status)) {
      discarded.push(id); continue;
    }
    const patch = { eventSeq: seq, updatedAt: new Date() };
    const validText = event.text == null ||
      (typeof event.text === "string" && event.text.length <= 2_000_000);
    const validThinking = event.thinking == null ||
      (typeof event.thinking === "string" && event.thinking.length <= 2_000_000);
    const validAsk = event.type !== "ask" || (event.ask && typeof event.ask === "object" &&
      typeof event.ask.nonce === "string" && event.ask.nonce.length > 0 && Array.isArray(event.ask.questions));
    const validType = ["progress", "final", "error", "ask"].includes(event.type);
    const eventBytes = new TextEncoder().encode(JSON.stringify({ text:event.text ?? "", thinking:event.thinking ?? "", result:event.result ?? null,
      ask:event.ask ?? null, error:event.error ?? null })).byteLength;
    const limit = row.finalReserveBytes == null ? 16 * 1024 * 1024 : Number(row.finalReserveBytes);
    const fitsReserve = Number.isSafeInteger(limit) && limit >= 0 && eventBytes <= limit;
    if (!validText || !validThinking || !validAsk || !validType || !fitsReserve) {
      // Нельзя выбросить событие и оставить последующие seq навсегда без
      // подтверждения. Завершаем попытку с явной ошибкой в том же CAS.
      patch.status = "result_ready";
      patch.error = fitsReserve ? "Некорректное событие задания" : "OUTPUT_TOO_LARGE";
      patch.question = null;
    } else if (event.type === "final") {
      if (event.text != null) patch.answerText = event.text;
      patch.status = "result_ready";
      // Отвеченный вопрос уходит в результат: метаданные финала покажут
      // вопросы и выбранные ответы вместе с ответом модели.
      const answered = row.question && row.question.state === "answered" ? row.question : null;
      patch.question = null;
      const finalResult = event.result ?? null;
      const thinking = event.thinking ?? finalResult?.thinking ?? row.result?.thinking;
      patch.result = typeof thinking === "string"
        ? { ...(finalResult && typeof finalResult === "object" && !Array.isArray(finalResult) ? finalResult : {}), thinking }
        : finalResult;
      if (answered) {
        patch.result = { ...(patch.result && typeof patch.result === "object" && !Array.isArray(patch.result) ? patch.result : {}), ask: answered };
      }
    } else if (event.type === "error") {
      if (event.text != null) patch.answerText = event.text;
      patch.status = "result_ready";
      patch.question = null;
      patch.error = String(event.error ?? "Ошибка выполнения задания").slice(0, 4000);
    } else if (event.type === "ask") {
      if (event.text != null) patch.answerText = event.text;
      patch.status = "waiting_question";
      patch.question = { ...event.ask, storedAt: Date.now(), state: "asked" };
    } else {
      if (event.text != null) patch.answerText = event.text;
      if (row.status === "dispatching") patch.status = "running";
      if (row.status === "waiting_question" && row.question?.state === "answered") {
        patch.status = "running";
        patch.question = null;
      }
    }
    if (validText && validThinking && validAsk && validType && fitsReserve && event.type !== "final" && event.thinking != null) {
      patch.result = { ...(row.result && typeof row.result === "object" && !Array.isArray(row.result) ? row.result : {}),
        thinking: event.thinking };
    }
    const result = await db.update(jobs).set(patch).where(and(owner,
      eq(jobs.attemptId, event.attemptId), eq(jobs.eventSeq, seq - 1),
      inArray(jobs.status, ["dispatching", "running", "waiting_question"]),
      sql`EXISTS (SELECT 1 FROM conversations c WHERE c.id = ${jobs.conversationId} AND c.tg_id = ${jobs.tgId} AND c.deleting_at IS NULL)`)).run();
    if (Number(result?.rowsAffected) === 1) {
      acknowledged.push(id);
      if (patch.status === "result_ready") terminalStored = true;
    }
    // Проигранный CAS повторяется телефоном: возможно, следующая попытка
    // уже закончилась или сменился её идентификатор.
  }
  if (terminalStored) {
    // Ошибка enqueue не отменяет уже сохранённое событие. Расписание
    // повторно найдёт result_ready, если этот запуск был потерян.
    try { await tasks.enqueue("jobFinalize", {}); } catch (_) {}
    try { await tasks.enqueue("jobDispatch", {}); } catch (_) {}
  }
  return { acknowledged, discarded };
}
