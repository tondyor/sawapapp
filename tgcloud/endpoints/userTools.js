import { db } from "sdk";
import { eq } from "sdk/db";
import { users } from "../schema.js";
import { ensureUser } from "../lib/chat.js";

// Имена web_search/open_url совпадают со схемами OPENAI_TOOLS телефон-агента
// (v13); github/gmail — подключаемые MCP-сервисы (v14): тумблер в списке MCP,
// по умолчанию ВЫКЛ (включение открывает окно OAuth-подключения).
const ALLOWED = ["web_search", "open_url", "github", "gmail"];
const DEFAULTS = { web_search: true, open_url: true, github: false, gmail: false };

function normalizeTools(raw) {
  const src = raw && typeof raw === "object" ? raw : null;
  const out = {};
  for (const key of ALLOWED) {
    out[key] = src ? src[key] !== false : DEFAULTS[key];
  }
  return out;
}

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  if (input && input.tools && typeof input.tools === "object") {
    const patch = {};
    for (const key of ALLOWED) {
      if (typeof input.tools[key] === "boolean") patch[key] = input.tools[key];
    }
    // Неизвестные ключи отбрасываются: сохраняем только валидные поля.
    // Пустой patch (нечего сохранить) колонку не трогает — иначе он затёр бы
    // ранее сохранённые настройки значениями по умолчанию.
    if (Object.keys(patch).length) {
      await db
        .update(users)
        .set({ tools: patch })
        .where(eq(users.id, userRow.id))
        .run();
    }
  }
  const fresh = await db
    .select()
    .from(users)
    .where(eq(users.id, userRow.id))
    .get();
  return { tools: normalizeTools(fresh?.tools ?? null) };
}
