import { db } from "sdk";
import { eq, and } from "sdk/db";
import { users } from "../schema.js";
import { ensureUser } from "../lib/chat.js";
import { CHAT_STYLES } from "../lib/config.js";

// Профиль текущего пользователя: вся строка таблицы users
// (создаётся/обновляется при каждом открытии Mini App из initData).
// Даты отдаются клиенту в epoch ms, как в listConversations.
export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const row = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userRow.id), eq(users.tgId, ctx.initData.user.id)))
    .get();
  const u = row ?? userRow;
  return {
    user: {
      id: u.id,
      tgId: u.tgId,
      name: u.name,
      lastName: u.lastName,
      username: u.username,
      languageCode: u.languageCode,
      photoUrl: u.photoUrl,
      isPremium: Boolean(u.isPremium),
      tools: u.tools ?? null,
      // Личные настройки: стиль — только значение из whitelist, иначе null.
      chatStyle: CHAT_STYLES.includes(u.chatStyle) ? u.chatStyle : null,
      customInstructions: u.customInstructions ?? null,
      city: u.city ?? null,
      age: u.age ?? null,
      createdAt: u.createdAt ? new Date(u.createdAt).getTime() : null,
      lastSeenAt: u.lastSeenAt ? new Date(u.lastSeenAt).getTime() : null,
    },
  };
}
