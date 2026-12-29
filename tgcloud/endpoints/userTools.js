import { db } from "sdk";
import { eq, and } from "sdk/db";
import { users } from "../schema.js";
import { ensureUser } from "../lib/chat.js";

// Имена совпадают со схемами OPENAI_TOOLS телефон-агента (v13): сервер
// кладёт включённые в задание, телефон фильтрует по списку.
const ALLOWED = [
  "web_search",
  "open_url",
  "calculator",
  "datetime",
  "file_inspect",
  "ask_user",
  "visualize",
];
const DEFAULTS = {
  web_search: true,
  open_url: true,
  calculator: true,
  datetime: true,
  file_inspect: true,
  ask_user: true,
  visualize: true,
};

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
        .where(and(eq(users.id, userRow.id), eq(users.tgId, ctx.initData.user.id)))
        .run();
    }
  }
  const fresh = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userRow.id), eq(users.tgId, ctx.initData.user.id)))
    .get();
  return { tools: normalizeTools(fresh?.tools ?? null) };
}
