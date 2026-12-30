import { db } from "sdk";
import { and, eq } from "sdk/db";
import { turns } from "../schema.js";
import { getConversationById, getHistory } from "./chat.js";
import { buildQueuedChatTask } from "./agent/chain.js";
import { sendTaskAsync, relayUnavailable } from "./relay.js";

// Legacy не имеет долговечного подтверждения приёма на телефоне. Как только
// nonce записан, попытку нельзя перевыдать только на основании таймаута.
export const LEGACY_CLAIM_MS = 60000;
export const CLAIM_LEGACY_SQL = `UPDATE turns SET llm_pending='legacy_claim',
  llm_ctx=json_set(coalesce(llm_ctx,'{}'),'$.legacyClaim',:claim,'$.legacyClaimAt',:now),updated_at=:now
  WHERE turn_id=:turnId AND tg_id=:tgId AND conversation_id=:conversationId AND status='generating'
    AND llm_pending IS NULL AND (llm_ctx IS NULL OR json_valid(llm_ctx))
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=turns.conversation_id AND c.tg_id=turns.tg_id AND c.deleting_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.turn_id=turns.turn_id AND j.tg_id=turns.tg_id AND j.conversation_id=turns.conversation_id)`;
export const COMMIT_LEGACY_SQL = `UPDATE turns SET llm_pending='chat',llm_ctx=:context,llm_sent_at=:now,updated_at=:now
  WHERE turn_id=:turnId AND tg_id=:tgId AND conversation_id=:conversationId AND status='generating'
    AND llm_pending='legacy_claim' AND json_extract(llm_ctx,'$.legacyClaim')=:claim
    AND EXISTS (SELECT 1 FROM conversations c WHERE c.id=turns.conversation_id AND c.tg_id=turns.tg_id
      AND c.deleting_at IS NULL AND c.history_version=:historyVersion)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.turn_id=turns.turn_id AND j.tg_id=turns.tg_id AND j.conversation_id=turns.conversation_id)`;
export const RELEASE_LEGACY_SQL = `UPDATE turns SET llm_pending=NULL,
  llm_ctx=json_remove(llm_ctx,'$.legacyClaim','$.legacyClaimAt'),updated_at=:now
  WHERE turn_id=:turnId AND tg_id=:tgId AND conversation_id=:conversationId AND status='generating'
    AND llm_pending='legacy_claim' AND json_valid(llm_ctx) AND json_extract(llm_ctx,'$.legacyClaim')=:claim
    AND CAST(json_extract(llm_ctx,'$.legacyClaimAt') AS INTEGER)<=:cutoff
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.turn_id=turns.turn_id AND j.tg_id=turns.tg_id AND j.conversation_id=turns.conversation_id)`;

function identifier() {
  const bytes = new Uint8Array(24); globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, n => n.toString(16).padStart(2,"0")).join("");
}

export async function startLegacyTurn({turnId,tgId,conversationId,send=sendTaskAsync,offline=relayUnavailable}) {
  if (await offline()) return { started:false, waiting:true };
  const now=Date.now(), claim=identifier();
  const identity={":turnId":turnId,":tgId":tgId,":conversationId":conversationId};
  const taken=await db.run(CLAIM_LEGACY_SQL,{...identity,":claim":claim,":now":now});
  if (Number(taken?.rowsAffected)!==1) return {started:false};
  const row=await db.select().from(turns).where(and(eq(turns.turnId,turnId),eq(turns.tgId,tgId),
    eq(turns.conversationId,conversationId),eq(turns.llmPending,"legacy_claim"))).get();
  const conv=await getConversationById(conversationId,tgId);
  if (!row || !conv) return {started:false};
  const history=await getHistory(conversationId,tgId);
  const task=await buildQueuedChatTask({turn:row,conv,history});
  const nonce=identifier();
  const context={nonce,kind:"chat",startedAt:now,model:task.model,effort:task.effort,
    ...(row.llmCtx?.compaction ? {compaction:row.llmCtx.compaction} : {})};
  const committed=await db.run(COMMIT_LEGACY_SQL,{...identity,":claim":claim,":context":JSON.stringify(context),
    ":historyVersion":Number(conv.historyVersion)||0,":now":Date.now()});
  if (Number(committed?.rowsAffected)!==1) return {started:false};
  const payload={type:"llm",turnId,tgId,nonce,kind:"chat",ingest:"chat",model:task.model,messages:task.messages,
    opts:task.opts ?? {}, ...(task.files ? {files:task.files} : {}), ...(task.messageId ? {messageId:task.messageId} : {}),
    ...(task.skills ? {skills:task.skills} : {}), ...(task.tools ? {tools:task.tools} : {})};
  try { await send(payload); return {started:true}; }
  catch (_) { return {started:false,uncertain:true}; }
}
