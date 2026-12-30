import { db } from "sdk";

// Единое правило записи сообщений (старый поток appendMessage и новая очередь):
// каждое записанное сообщение продвигает время активности диалога, а
// автоназвание ставится только пока название пустое или это заглушка
// «Новый диалог». Названия, заданные пользователем вручную, не перезаписываются.
export const TOUCH_CONVERSATION_SQL = `UPDATE conversations SET updated_at=:now,
  title=CASE WHEN :setTitle=1 AND (title IS NULL OR title='Новый диалог') THEN substr(:content,1,80) ELSE title END
WHERE id=:conversationId AND tg_id=:tgId AND deleting_at IS NULL`;

// Правка сообщения: автоназвание следует за новым текстом только когда оно
// совпадало со старым текстом сообщения (иначе это ручное название).
export const TOUCH_TITLE_ON_EDIT_SQL = `UPDATE conversations SET
  title=CASE WHEN title IS NOT NULL AND title=substr(:oldContent,1,80) THEN substr(:content,1,80) ELSE title END,
  updated_at=:now
WHERE id=:conversationId AND tg_id=:tgId AND deleting_at IS NULL`;

export async function touchConversation({ tgId, conversationId, content = "", setTitle = false }) {
  if (!Number.isSafeInteger(tgId) || tgId <= 0 || !Number.isSafeInteger(conversationId) || conversationId <= 0)
    throw new Error("Некорректная активность диалога");
  // Колонка updated_at — секунды (mode: "timestamp"), как пишут appendMessage
  // и newConversationForRequest; миллисекунды сломали бы сортировку шторки.
  await db.run(TOUCH_CONVERSATION_SQL, { ":tgId": tgId, ":conversationId": conversationId,
    ":content": String(content ?? ""), ":setTitle": setTitle ? 1 : 0, ":now": Math.floor(Date.now() / 1000) });
}

export async function touchTitleOnEdit({ tgId, conversationId, oldContent, content }) {
  if (!Number.isSafeInteger(tgId) || tgId <= 0 || !Number.isSafeInteger(conversationId) || conversationId <= 0)
    throw new Error("Некорректная правка названия диалога");
  await db.run(TOUCH_TITLE_ON_EDIT_SQL, { ":tgId": tgId, ":conversationId": conversationId,
    ":oldContent": String(oldContent ?? ""), ":content": String(content ?? ""), ":now": Math.floor(Date.now() / 1000) });
}
