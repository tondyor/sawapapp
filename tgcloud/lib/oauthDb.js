// Адаптер БД для oauthStore: drizzle-подобный DSL sdk → простой интерфейс
// dbq (getOauth/upsertOauth/deleteOauth/getPending/insertPending/deletePending).
// Тонкий слой без логики — синтаксис проверяется esbuild, живое поведение —
// платформой. Импортирует sdk, поэтому в Node-тестах не используется.

import { db } from "sdk";
import { and, eq } from "sdk/db";
import { userOauth, oauthPending, appSecrets, settings } from "../schema.js";

export function oauthDbq() {
  return {
    async getOauth(tgId, service) {
      return db
        .select()
        .from(userOauth)
        .where(and(eq(userOauth.tgId, tgId), eq(userOauth.service, service)))
        .get();
    },
    async upsertOauth(row) {
      const existing = await db
        .select({ id: userOauth.id })
        .from(userOauth)
        .where(and(eq(userOauth.tgId, row.tgId), eq(userOauth.service, row.service)))
        .get();
      if (existing) {
        await db.update(userOauth).set(row).where(eq(userOauth.id, existing.id)).run();
      } else {
        await db.insert(userOauth).values(row).run();
      }
    },
    async deleteOauth(tgId, service) {
      await db
        .delete(userOauth)
        .where(and(eq(userOauth.tgId, tgId), eq(userOauth.service, service)))
        .run();
    },
    async getPending(state) {
      return db.select().from(oauthPending).where(eq(oauthPending.state, state)).get();
    },
    async insertPending(row) {
      await db.insert(oauthPending).values(row).run();
    },
    async deletePending(state) {
      await db.delete(oauthPending).where(eq(oauthPending.state, state)).run();
    },
    // --- app_secrets (защищённая таблица секретов приложения) ---
    async getAppSecret(key) {
      return db.select().from(appSecrets).where(eq(appSecrets.key, key)).get();
    },
    async upsertAppSecret(row) {
      await db
        .insert(appSecrets)
        .values(row)
        .onConflictDoUpdate({
          target: appSecrets.key,
          set: { enc: row.enc, updatedAt: row.updatedAt },
        })
        .run();
    },
    async deleteAppSecret(key) {
      await db.delete(appSecrets).where(eq(appSecrets.key, key)).run();
    },
    // --- settings (не-секретные; username бота для моста OAuth) ---
    async getSetting(key) {
      const row = await db.select().from(settings).where(eq(settings.key, key)).get();
      return row?.value ?? null;
    },
    async setSetting(key, value) {
      await db
        .insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } })
        .run();
    },
  };
}
