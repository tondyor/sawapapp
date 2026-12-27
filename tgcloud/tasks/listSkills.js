// Показывает текущий список скиллов из БД.
// Запуск: npx tgcloud run tasks/listSkills
import { db } from "sdk";
import { skills } from "../schema.js";

export default async function listSkills() {
  const rows = await db.select().from(skills).all();
  return { ok: true, skills: rows };
}
