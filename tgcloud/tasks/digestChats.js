import { runDigestChats } from "../lib/digest.js";

// Ежедневный (или ручной) проход по чатам без резюме. Задание модели
// выполняет телефон, порциями: остались чаты — таск досылает себя в очередь.
// Запуск вручную: npx tgcloud run tasks/digestChats '{ dryRun: true }'
export default async function (input) {
  return runDigestChats(input ?? {});
}
