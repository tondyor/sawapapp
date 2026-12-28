// Список доступных скиллов для Mini App: только включённые,
// без полного содержимого — его агент получает через read_skill.
import { db } from "sdk";
import { eq } from "sdk/db";
import { skills } from "../schema.js";

export default async function listSkills() {
  const rows = await db
    .select({
      slug: skills.slug,
      name: skills.name,
      description: skills.description,
      version: skills.version,
    })
    .from(skills)
    .where(eq(skills.enabled, true))
    .orderBy(skills.id)
    .all();
  return { ok: true, skills: rows };
}
