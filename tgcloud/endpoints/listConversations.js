import { db } from "sdk";
import { sql } from "sdk/db";
import { ensureUser } from "../lib/chat.js";
export default async function (input, ctx) {
  const tgUser = ctx.initData.user;
  await ensureUser(tgUser);
  const limit = Math.min(Number(input?.limit) || 60, 100);
  const rows = await db.all(sql`
    SELECT c.id,
           c.title,
           c.updated_at  AS updatedAt,
           (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.tg_id = ${tgUser.id} ORDER BY m.id DESC LIMIT 1) AS preview,
           (SELECT role    FROM messages m WHERE m.conversation_id = c.id AND m.tg_id = ${tgUser.id} ORDER BY m.id DESC LIMIT 1) AS previewRole
    FROM conversations c
    WHERE c.tg_id = ${tgUser.id} AND c.deleting_at IS NULL
    ORDER BY c.updated_at DESC
    LIMIT ${limit}
  `);
  return {
    conversations: rows.map((r) => ({
      id: r.id,
      title: r.title ?? "Без названия",
      updatedAt: (r.updatedAt ?? 0) * 1e3,
      preview: r.preview ? String(r.preview).slice(0, 110) : null,
      previewRole: r.previewRole ?? null,
    })),
  };
}
