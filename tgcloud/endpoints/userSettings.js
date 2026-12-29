import { db } from "sdk";
import { eq, and } from "sdk/db";
import { users } from "../schema.js";
import { ensureUser } from "../lib/chat.js";
import { CHAT_STYLES } from "../lib/config.js";

// Личные настройки пользователя (шторка профиля): стиль общения,
// пользовательские инструкции, город и возраст. Стиль хранит РОВНО одно
// значение из CHAT_STYLES — постороннее отбрасывается, в колонку не попадает.
const MAX_INSTRUCTIONS = 2000;
const MAX_CITY = 80;
const MAX_AGE = 120;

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
  if (input && "city" in input) {
    const v = input.city;
    if (v == null) patch.city = null;
    else {
      const t = String(v).trim();
      patch.city = t ? t.slice(0, MAX_CITY) : null;
    }
  }
  if (input && "age" in input) {
    const v = input.age;
    if (v == null || v === "") patch.age = null;
    else {
      const n = Math.trunc(Number(v));
      // Возраст — только целое в разумных пределах; мусор не сохраняется.
      if (Number.isFinite(n) && n >= 1 && n <= MAX_AGE) patch.age = n;
    }
  }
  // Пустой patch колонки не трогает — не затирает ранее сохранённое.
  if (Object.keys(patch).length) {
    await db
      .update(users)
      .set(patch)
      .where(and(eq(users.id, userRow.id), eq(users.tgId, ctx.initData.user.id)))
      .run();
  }
  const fresh = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userRow.id), eq(users.tgId, ctx.initData.user.id)))
    .get();
  return {
    chatStyle: CHAT_STYLES.includes(fresh?.chatStyle) ? fresh.chatStyle : null,
    customInstructions: fresh?.customInstructions ?? null,
    city: fresh?.city ?? null,
    age: fresh?.age ?? null,
  };
}
