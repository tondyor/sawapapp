import { db } from "sdk";
import { eq } from "sdk/db";
import { users } from "../schema.js";
import { ensureUser } from "../lib/chat.js";
import { CHAT_STYLES } from "../lib/config.js";

// Личные настройки пользователя (шторка профиля): стиль общения и
// пользовательские инструкции. Стиль хранит РОВНО одно значение из
// CHAT_STYLES — постороннее отбрасывается, в колонку не попадает.
const MAX_INSTRUCTIONS = 2000;

export default async function (input, ctx) {
  const userRow = await ensureUser(ctx.initData.user);
  const patch = {};
  if (input && "chatStyle" in input) {
    const s = input.chatStyle;
    // null = сброс выбора; иначе только значение из whitelist.
    if (s === null) patch.chatStyle = null;
    else if (CHAT_STYLES.includes(s)) patch.chatStyle = s;
  }
  if (input && "customInstructions" in input) {
    const v = input.customInstructions;
    if (v == null) patch.customInstructions = null;
    else {
      const t = String(v).trim();
      patch.customInstructions = t ? t.slice(0, MAX_INSTRUCTIONS) : null;
    }
  }
  // Пустой patch колонки не трогает — не затирает ранее сохранённое.
  if (Object.keys(patch).length) {
    await db
      .update(users)
      .set(patch)
      .where(eq(users.id, userRow.id))
      .run();
  }
  const fresh = await db
    .select()
    .from(users)
    .where(eq(users.id, userRow.id))
    .get();
  return {
    chatStyle: CHAT_STYLES.includes(fresh?.chatStyle) ? fresh.chatStyle : null,
    customInstructions: fresh?.customInstructions ?? null,
  };
}
