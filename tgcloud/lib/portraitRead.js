import { db, cache, tasks } from "sdk";
import { sql } from "sdk/db";

// Сверка и чтение выполняются одним запросом: модель получает портрет лишь
// при совпадении сохранённого снимка со всеми текущими диалогами владельца.
export async function readCurrentPortrait(tgId) {
  const owner = Number(tgId);
  if (!Number.isSafeInteger(owner) || owner <= 0) return null;
  const rows = await db.all(sql`
    WITH current_state AS (
      SELECT COALESCE(json_group_array(json_array(id, history_version, title, summary, updated_at, deleting_at)), '[]') AS snapshot
      FROM (SELECT id, history_version, title, summary, updated_at, deleting_at
        FROM conversations WHERE tg_id = ${owner} ORDER BY id)
    )
    SELECT CASE WHEN u.portrait_snapshot = current_state.snapshot THEN u.portrait ELSE NULL END AS portrait,
      EXISTS(SELECT 1 FROM conversations c WHERE c.tg_id = ${owner} AND c.summary IS NOT NULL AND c.deleting_at IS NULL) AS has_summaries
    FROM users u CROSS JOIN current_state WHERE u.tg_id = ${owner} LIMIT 1
  `);
  const row = rows?.[0];
  if (typeof row?.portrait === "string" && row.portrait) return row.portrait;
  if (row?.has_summaries) {
    const key = `portrait-refresh:${owner}`;
    try {
      if (await cache.add(key, 1, { ttl: 300 })) {
        try { await tasks.enqueue("digestProfile", { tgId: owner }); }
        catch (_) { await cache.delete(key); }
      }
    } catch (_) {}
  }
  return null;
}
