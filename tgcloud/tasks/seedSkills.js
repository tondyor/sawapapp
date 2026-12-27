// Сидер скиллов: добавляет скиллы агента, если их нет.
// Запуск: npx tgcloud run tasks/seedSkills
import { db } from "sdk";
import { skills } from "../schema.js";
import * as cryptoMarketAnalysis from "../lib/skills/cryptoMarketAnalysis.js";

const SKILLS = [cryptoMarketAnalysis];

export default async function seedSkills() {
  const results = [];
  for (const skill of SKILLS) {
    const { slug, name, description, content } = skill;
    await db
      .insert(skills)
      .values({ slug, name, description, content })
      .onConflictDoUpdate({
        target: skills.slug,
        set: { name, description, content, updatedAt: new Date() },
      })
      .run();
    results.push(slug);
  }
  return { ok: true, seeded: results };
}
