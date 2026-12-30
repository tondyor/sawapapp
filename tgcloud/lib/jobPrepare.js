import { db, tasks } from "sdk";
import { and, eq } from "sdk/db";
import { jobs, messages } from "../schema.js";
import { getConversationById, getHistory, compactIfNeeded } from "./chat.js";
import { touchConversation, touchTitleOnEdit } from "./conversationActivity.js";
import { resolveSelection } from "./nvidia.js";
import { buildQueuedChatTask } from "./agent/chain.js";
import { stopJob } from "./jobStop.js";

export const ADVANCE_JOB_HISTORY_SQL = `UPDATE conversations SET history_version=:historyVersion
  WHERE id=:conversationId AND tg_id=:tgId AND deleting_at IS NULL AND history_version=:historyVersion-1
    AND EXISTS (SELECT 1 FROM jobs j WHERE j.job_id=:jobId AND j.tg_id=:tgId
      AND j.conversation_id=:conversationId AND j.status='preparing' AND j.history_version=:historyVersion)`;

export const INSERT_JOB_INPUT_SQL = `INSERT INTO messages(tg_id,conversation_id,role,content,meta,job_id,created_at)
  SELECT j.tg_id,j.conversation_id,'user',:content,:meta,j.job_id,:now FROM jobs j
  JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='preparing'
    AND c.deleting_at IS NULL AND c.history_version=j.history_version
  ON CONFLICT(job_id,role) DO NOTHING`;

export const INSERT_JOB_FILE_SQL = `INSERT INTO message_files(message_id,tg_id,idx,kind,name,mime,size,text,data_url,created_at)
  SELECT :messageId,j.tg_id,:idx,:kind,:name,:mime,:size,:text,:dataUrl,:now FROM jobs j
  JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  JOIN messages m ON m.id=:messageId AND m.job_id=j.job_id AND m.role='user'
    AND m.tg_id=j.tg_id AND m.conversation_id=j.conversation_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='preparing'
    AND c.deleting_at IS NULL AND c.history_version=j.history_version
    AND NOT EXISTS (SELECT 1 FROM message_files f WHERE f.message_id=m.id AND f.tg_id=j.tg_id AND f.idx=:idx)`;

const PREPARE_GUARD = `EXISTS (SELECT 1 FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId AND j.status='preparing'
    AND c.deleting_at IS NULL AND c.history_version=j.history_version)`;
export const EDIT_JOB_INPUT_SQL = `UPDATE messages SET content=:content
  WHERE id=:messageId AND tg_id=:tgId AND conversation_id=:conversationId AND role='user' AND ${PREPARE_GUARD}`;
export const DELETE_JOB_TAIL_FILES_SQL = `DELETE FROM message_files WHERE tg_id=:tgId
  AND message_id IN (SELECT m.id FROM messages m WHERE m.tg_id=:tgId AND m.conversation_id=:conversationId AND m.id>:messageId)
  AND ${PREPARE_GUARD}`;
export const DELETE_JOB_TAIL_SQL = `DELETE FROM messages WHERE tg_id=:tgId AND conversation_id=:conversationId AND id>:messageId
  AND ${PREPARE_GUARD}`;
export const RESET_JOB_HISTORY_SQL = `UPDATE conversations SET summary=NULL,
  checkpoint=CASE WHEN checkpoint_upto>:messageId OR (:isEdit=1 AND checkpoint_upto>=:messageId) THEN NULL ELSE checkpoint END,
  checkpoint_upto=CASE WHEN checkpoint_upto>:messageId OR (:isEdit=1 AND checkpoint_upto>=:messageId) THEN NULL ELSE checkpoint_upto END,
  compaction=CASE WHEN coalesce(json_extract(compaction,'$.upto'),0)>:messageId
    OR (:isEdit=1 AND coalesce(json_extract(compaction,'$.upto'),0)>=:messageId) THEN NULL ELSE compaction END
  WHERE id=:conversationId AND tg_id=:tgId AND ${PREPARE_GUARD}`;

export const RESIZE_JOB_SQL = `UPDATE jobs SET reserved_bytes=:requiredBytes,updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId AND status='preparing'
    AND :requiredBytes <= owner_byte_limit AND :requiredBytes <= global_byte_limit
    AND (SELECT coalesce(sum(other.reserved_bytes),0) FROM jobs other WHERE other.tg_id=jobs.tg_id
      AND other.job_id<>jobs.job_id AND other.status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')
      AND NOT (other.status='preparing' AND coalesce(json_extract(other.input_snapshot,'$.waitingCapacity'),0)=1))
      + :requiredBytes <= owner_byte_limit
    AND (SELECT coalesce(sum(other.reserved_bytes),0) FROM jobs other WHERE other.job_id<>jobs.job_id
      AND other.status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing')
      AND NOT (other.status='preparing' AND coalesce(json_extract(other.input_snapshot,'$.waitingCapacity'),0)=1))
      + :requiredBytes <= global_byte_limit`;

// Проекция создаётся до перевода jobs в queued. Повтор после сбоя находит
// ту же строку turns; задание ещё не выдаётся, пока она не появилась.
export const PROJECT_PREPARED_SQL = `INSERT INTO turns
  (turn_id, tg_id, conversation_id, status, question, answer_text, answer_done, created_at, updated_at)
  SELECT j.turn_id, j.tg_id, j.conversation_id, 'generating', :question, '', 0, :now, :now
  FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id
  WHERE j.job_id=:jobId AND j.tg_id=:tgId AND j.conversation_id=:conversationId
    AND j.status='preparing' AND c.deleting_at IS NULL AND c.history_version=:historyVersion
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id=:messageId AND m.tg_id=j.tg_id
      AND m.conversation_id=j.conversation_id AND m.role='user')
  ON CONFLICT(turn_id) DO NOTHING`;

export const ACTIVATE_PREPARED_SQL = `UPDATE jobs SET status=CASE WHEN coalesce(stop_requested,0)=1 THEN 'stopped' ELSE 'queued' END, input_message_id=:messageId,
  history_version=:historyVersion, input_snapshot=:snapshot, updated_at=:now
  WHERE job_id=:jobId AND tg_id=:tgId AND conversation_id=:conversationId AND status='preparing'
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=jobs.conversation_id AND c.tg_id=jobs.tg_id
      AND c.deleting_at IS NULL AND c.history_version=:historyVersion)
    AND EXISTS (SELECT 1 FROM messages m WHERE m.id=:messageId AND m.tg_id=jobs.tg_id
      AND m.conversation_id=jobs.conversation_id AND m.role='user')
    AND EXISTS (SELECT 1 FROM turns t WHERE t.turn_id=jobs.turn_id AND t.tg_id=jobs.tg_id
      AND t.conversation_id=jobs.conversation_id AND t.status='generating')`;

export async function activatePreparedJob({ jobId, tgId, conversationId, messageId, historyVersion, question, snapshot }) {
  if (typeof jobId !== "string" || !jobId || ![tgId, conversationId, messageId].every(n => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(historyVersion) || historyVersion < 0 || typeof question !== "string" || !snapshot || typeof snapshot !== "object") {
    throw new Error("Некорректные данные подготовленного задания");
  }
  const params = { ":jobId": jobId, ":tgId": tgId, ":conversationId": conversationId,
    ":messageId": messageId, ":historyVersion": historyVersion, ":now": Date.now() };
  await db.run(PROJECT_PREPARED_SQL, { ...params, ":question": question });
  const result = await db.run(ACTIVATE_PREPARED_SQL, { ...params, ":snapshot": JSON.stringify(snapshot) });
  return { activated: Number(result?.rowsAffected) === 1 };
}

// Повторяется после обрыва: каждое изменение проверяет актуальное состояние
// задания в самом SQL, а сообщение и файлы вставляются идемпотентно.
export async function resumePreparingJob({ jobId, tgId, conversationId }) {
  const job = await db.select().from(jobs).where(and(eq(jobs.jobId, jobId), eq(jobs.tgId, tgId),
    eq(jobs.conversationId, conversationId))).get();
  if (!job || job.status !== "preparing") return { activated:false };
  const request = job.requestSnapshot?.request;
  if (!request) return { activated:false, invalid:true };
  let content = String(request.text ?? "").trim();
  const attachments = Array.isArray(request.attachments) ? request.attachments : [];
  const fromMessageId = Number(request.fromMessageId) || 0;
  if (!fromMessageId && !content && !attachments.length) return { activated:false, invalid:true };
  let original = null;
  if (fromMessageId) {
    original = await db.select().from(messages).where(and(eq(messages.id,fromMessageId),eq(messages.tgId,tgId),
      eq(messages.conversationId,conversationId),eq(messages.role,"user"))).get();
    if (!original) return { activated:false, invalid:true };
    content = request.editContent == null ? String(original.content ?? "").trim() : String(request.editContent).trim();
    if (request.editContent != null && !content) return { activated:false, invalid:true };
  }
  const params = { ":jobId":jobId, ":tgId":tgId, ":conversationId":conversationId, ":now":Date.now() };
  await db.run(ADVANCE_JOB_HISTORY_SQL, { ":jobId":jobId, ":tgId":tgId, ":conversationId":conversationId,
    ":historyVersion":Number(job.historyVersion) });
  let msg;
  if (fromMessageId) {
    const p = { ":jobId":jobId, ":tgId":tgId, ":conversationId":conversationId, ":messageId":fromMessageId };
    if (request.editContent != null) await db.run(EDIT_JOB_INPUT_SQL, { ...p, ":content":content });
    await db.run(DELETE_JOB_TAIL_FILES_SQL, p);
    await db.run(DELETE_JOB_TAIL_SQL, p);
    await db.run(RESET_JOB_HISTORY_SQL, { ...p, ":isEdit":request.editContent != null ? 1 : 0 });
    msg = await db.select().from(messages).where(and(eq(messages.id,fromMessageId),eq(messages.tgId,tgId),
      eq(messages.conversationId,conversationId),eq(messages.role,"user"))).get();
  } else {
    const meta = JSON.stringify({ ...(request.ask ? { ask:request.ask } : {}), tokensEstimate:Math.max(1, Math.round(content.length / 4)) });
    await db.run(INSERT_JOB_INPUT_SQL, { ...params, ":content":content, ":meta":meta });
    msg = await db.select().from(messages).where(and(eq(messages.jobId, jobId), eq(messages.tgId, tgId),
      eq(messages.conversationId, conversationId), eq(messages.role,"user"))).get();
  }
  if (!msg) return { activated:false };
  // Активность и автоназвание — как в старом потоке appendMessage:
  // название следует за первым сообщением или за правкой своего текста.
  if (fromMessageId) {
    try { await touchTitleOnEdit({ tgId, conversationId, oldContent: original?.content, content }); } catch (_) {}
    await touchConversation({ tgId, conversationId, content });
  } else {
    // Автоназвание: без текста сообщение помечается «(вложение)» — пустая
    // строка навсегда заблокировала бы гард «title IS NULL OR 'Новый диалог'».
    await touchConversation({ tgId, conversationId, content: content || "(вложение)", setTitle: true });
  }
  for (let i=0; !fromMessageId && i<attachments.length; i++) {
    const a = attachments[i];
    await db.run(INSERT_JOB_FILE_SQL, { ...params, ":messageId":msg.id, ":idx":i+1,
      ":kind":a.kind === "image" ? "image" : "file", ":name":String(a.name ?? "файл"),
      ":mime":String(a.mime ?? ""), ":size":Number(a.size)||0,
      ":text":typeof a.text === "string" ? a.text : null, ":dataUrl":typeof a.dataUrl === "string" ? a.dataUrl : null });
  }
  const fileCount = await db.get(`SELECT count(*) AS n FROM message_files WHERE message_id=:messageId AND tg_id=:tgId`,
    { ":messageId":msg.id, ":tgId":tgId });
  if (!fromMessageId && Number(fileCount?.n) !== attachments.length) return { activated:false };
  if (job.inputSnapshot?.waitingCapacity === true) {
    await db.run(PROJECT_PREPARED_SQL, { ...params, ':messageId':msg.id,
      ':historyVersion':Number(job.historyVersion), ':question':content || '(вложение)' });
    await db.update(jobs).set({ inputMessageId:msg.id }).where(and(eq(jobs.jobId,jobId),
      eq(jobs.tgId,tgId),eq(jobs.conversationId,conversationId),eq(jobs.status,'preparing'))).run();
    try { await tasks.enqueue('jobRecover', {}); } catch (_) {}
    return { activated:false, waitingCapacity:true, userMessageId:msg.id };
  }
  const conv = await getConversationById(conversationId, tgId);
  if (!conv || Number(conv.historyVersion) !== Number(job.historyVersion)) return { activated:false };
  // Автосжатие длинной истории (как в старом потоке prepareTurn): ставит
  // checkpoint-задание телефону и не блокирует подготовку при сбое.
  try { await compactIfNeeded(conv); } catch (_) {}
  const history = await getHistory(conversationId, tgId);
  const selection = await resolveSelection({ model:request.model, effort:request.effort });
  const task = await buildQueuedChatTask({ conv, history, inputMessageId:msg.id,
    turn:{ llmCtx:{ model:selection.model, effort:selection.effort } } });
  const payload = { kind:task.kind, model:task.model, messages:task.messages, opts:task.opts,
    ...(task.files ? { files:task.files } : {}), ...(task.messageId ? { messageId:task.messageId } : {}),
    ...(task.skills ? { skills:task.skills } : {}), ...(task.tools ? { tools:task.tools } : {}) };
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ type:"job",jobId,tgId,conversationId,
    attemptId:"x".repeat(48),payload })).byteLength;
  if (payloadBytes > 20 * 1024 * 1024) {
    await db.run(PROJECT_PREPARED_SQL, { ...params, ":messageId":msg.id, ":historyVersion":Number(job.historyVersion),
      ":question":content || "(вложение)" });
    await db.update(jobs).set({ status:"result_ready",error:"PAYLOAD_TOO_LARGE",updatedAt:new Date() })
      .where(and(eq(jobs.jobId,jobId),eq(jobs.tgId,tgId),eq(jobs.conversationId,conversationId),eq(jobs.status,"preparing"))).run();
    try { await tasks.enqueue("jobFinalize", {}); } catch (_) {}
    return { activated:false, permanentError:true, userMessageId:msg.id };
  }
  const requestBytes = new TextEncoder().encode(JSON.stringify(job.requestSnapshot)).byteLength;
  const fileBytes = new TextEncoder().encode(JSON.stringify(attachments)).byteLength;
  const requiredBytes = requestBytes + fileBytes + payloadBytes + Number(job.finalReserveBytes || 0) + 65536;
  const resized = await db.run(RESIZE_JOB_SQL, { ...params, ":requiredBytes":requiredBytes });
  if (Number(resized?.rowsAffected) !== 1) return { activated:false, waitingCapacity:true, userMessageId:msg.id };
  const result = await activatePreparedJob({ jobId,tgId,conversationId,messageId:msg.id,
    historyVersion:Number(job.historyVersion),question:content || "(вложение)",snapshot:{ payload } });
  if (result.activated) {
    const current = await db.select().from(jobs).where(and(eq(jobs.jobId,jobId),eq(jobs.tgId,tgId),
      eq(jobs.conversationId,conversationId))).get();
    if (current?.status === "stopped") await stopJob({ turnId:current.turnId,tgId });
    else { try { await tasks.enqueue("jobDispatch", {}); } catch (_) {} }
  }
  return { ...result, userMessageId:msg.id };
}
