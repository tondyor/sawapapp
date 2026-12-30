// Этап 5: остановка хода без зависания кнопки «Стоп».
// Подтверждённый терминальный статус убирает ход из ленты; любой
// неподтверждённый ответ (stopPending / generating) переводит ход в
// состояние «stopping»: интерфейс честно показывает «Останавливаю…»,
// финальный статус придёт фоновым опросом.
export function applyStopResponse(turnMap, key, resp) {
  const next = { ...(turnMap ?? {}) };
  const status = String(resp?.status ?? "");
  if (["stopped", "done", "error"].includes(status)) {
    delete next[key];
    return { turnMap: next, confirmed: true };
  }
  if (next[key]) next[key] = { ...next[key], status: "stopping", stopPending: true };
  return { turnMap: next, confirmed: false };
}
