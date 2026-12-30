import { db, EndpointError } from "sdk";
import { ADMIN_TG_IDS } from "../lib/config.js";

// Одноразовое восстановление существующих данных чатов (Этап 8):
// автоназвания, время активности и метаданные финальных сообщений из
// результатов заданий. Только UPDATE существующих записей — удалённые при
// перегенерации ответы не возвращаются; обрабатываются лишь записи с
// подтверждённой связью владелец, диалога, задания и сообщения.

// Название: первые 80 символов первого сообщения пользователя, только пока
// название пустое или это заглушка «Новый диалог» (ручные названия целы).
const REPAIR_TITLES_SQL = `UPDATE conversations SET
  title=substr((SELECT m.content FROM messages m WHERE m.conversation_id=conversations.id
    AND m.tg_id=conversations.tg_id AND m.role='user' ORDER BY m.id LIMIT 1),1,80)
  WHERE deleting_at IS NULL AND (title IS NULL OR title='Новый диалог')
    AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=conversations.id
      AND m.tg_id=conversations.tg_id AND m.role='user' AND length(trim(m.content))>0)`;

// Активность: время последнего сообщения диалога (created_at в миллисекундах,
// updated_at в секундах), только когда отстало.
const REPAIR_ACTIVITY_SQL = `UPDATE conversations SET
  updated_at=(SELECT max(coalesce(m.created_at,0))/1000 FROM messages m
    WHERE m.conversation_id=conversations.id AND m.tg_id=conversations.tg_id)
  WHERE deleting_at IS NULL
    AND (SELECT max(coalesce(m.created_at,0)) FROM messages m
      WHERE m.conversation_id=conversations.id AND m.tg_id=conversations.tg_id) > 0
    AND coalesce(updated_at,0) < (SELECT max(coalesce(m.created_at,0))/1000 FROM messages m
      WHERE m.conversation_id=conversations.id AND m.tg_id=conversations.tg_id)`;

// Метаданные финального ответа из задания: модель, уровень, токены, thinking.
// Связь подтверждается всеми четырьмя полями; без модели в payload — пропуск.
const REPAIR_META_SQL = `UPDATE messages SET
  meta=(SELECT json_set(CASE WHEN json_valid(messages.meta) THEN messages.meta ELSE '{}' END,
      '$.model', json_extract(j.input_snapshot,'$.payload.model'),
      '$.reasoningEffort', json_extract(j.input_snapshot,'$.payload.opts.reasoningEffort'),
      '$.thinking', substr(json_extract(j.result,'$.thinking'),1,30000),
      '$.tokens', json_object('prompt', json_extract(j.result,'$.usage.prompt_tokens'),
        'completion', json_extract(j.result,'$.usage.completion_tokens'),
        'total', json_extract(j.result,'$.usage.total_tokens')))
    FROM jobs j, conversations c
    WHERE j.job_id=messages.job_id AND j.status='done' AND j.answer_message_id=messages.id
      AND j.tg_id=messages.tg_id AND j.conversation_id=messages.conversation_id
      AND c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.deleting_at IS NULL
      AND json_valid(j.input_snapshot)
      AND json_extract(j.input_snapshot,'$.payload.model') IS NOT NULL)
  WHERE role='assistant' AND job_id IS NOT NULL
    AND (meta IS NULL OR NOT json_valid(meta) OR json_extract(meta,'$.model') IS NULL)
    AND EXISTS (SELECT 1 FROM jobs j, conversations c
      WHERE j.job_id=messages.job_id AND j.status='done' AND j.answer_message_id=messages.id
        AND j.tg_id=messages.tg_id AND j.conversation_id=messages.conversation_id
        AND c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.deleting_at IS NULL
        AND json_valid(j.input_snapshot)
        AND json_extract(j.input_snapshot,'$.payload.model') IS NOT NULL)`;

export default async function (input, ctx) {
  const uid = ctx.initData.user?.id;
  if (!ADMIN_TG_IDS.includes(uid)) {
    throw new EndpointError("Доступ запрещён", { code: "FORBIDDEN" });
  }
  const titles = await db.run(REPAIR_TITLES_SQL);
  const activity = await db.run(REPAIR_ACTIVITY_SQL);
  const meta = await db.run(REPAIR_META_SQL);
  return {
    titles: Number(titles?.rowsAffected ?? 0),
    activity: Number(activity?.rowsAffected ?? 0),
    meta: Number(meta?.rowsAffected ?? 0),
  };
}
