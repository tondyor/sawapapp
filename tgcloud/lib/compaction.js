// Правило границы отката: сжатая версия диалога описывает сообщения
// id <= checkpoint_upto; ожидающее ручное сжатие накроет сообщения
// до compaction.upto. Откат к messageId пересекает границу, если он
// раньше любой из этих точек: тогда сводка описывает уже удалённые
// сообщения и её надо сбросить. Чистая функция без "sdk" — проверяется
// тестами tests/compaction.test.js.
export function shouldInvalidateCompaction(
  { checkpointUpto = null, compactionUpto = null } = {},
  messageId = 0,
) {
  const target = Number(messageId) || 0;
  return (
    (Number(checkpointUpto) || 0) > target ||
    (Number(compactionUpto) || 0) > target
  );
}
