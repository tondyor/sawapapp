// Сидер скиллов: добавляет скиллы агента, если их нет.
// Запуск: npx tgcloud run tasks/seedSkills
import { db } from "sdk";
import { eq } from "sdk/db";
import { skills } from "../schema.js";
import * as cryptoMarketAnalysis from "../lib/skills/cryptoMarketAnalysis.js";
import * as diagrams from "../lib/skills/diagrams.js";

const SKILLS = [cryptoMarketAnalysis, diagrams];
// Прежние slug'и, которые переименованы: после сида удаляем, чтобы не
// оставалось дубля включённого скилла под старым именем.
const LEGACY_SLUGS = ["crypto-market-analysis"];

export default async function seedSkills() {
  const results = [];
  for (const legacySlug of LEGACY_SLUGS) {
    await db.delete(skills).where(eq(skills.slug, legacySlug));
  }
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
