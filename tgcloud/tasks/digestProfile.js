import { runDigestProfile } from "../lib/digest.js";

// Ежедневный (или ручной) пересбор портрета пользователя по последним
// резюме его чатов. Запуск вручную:
// npx tgcloud run tasks/digestProfile '{ dryRun: true }'
export default async function (input) {
  return runDigestProfile(input ?? {});
}
