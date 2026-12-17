// Правило границы отката: сжатая версия диалога (чекпоинт) описывает
// сообщения id <= checkpoint_upto; ожидающее ручное сжатие накроет
// сообщения до compaction.upto. Откат к messageId пересекает границу,
// если он раньше любой из этих точек — тогда сводка описывает уже
// удалённые сообщения и её надо сбросить.
import test from "node:test";
import assert from "node:assert/strict";
import { shouldInvalidateCompaction } from "../tgcloud/lib/compaction.js";

test("откат до курсора пересекает сжатие", () => {
  assert.equal(shouldInvalidateCompaction({ checkpointUpto: 50 }, 49), true);
});

test("откат ровно по курсору сжатие не трогает", () => {
  assert.equal(shouldInvalidateCompaction({ checkpointUpto: 50 }, 50), false);
});

test("откат после курсора сжатие не трогает", () => {
  assert.equal(shouldInvalidateCompaction({ checkpointUpto: 50 }, 51), false);
});

test("ожидающее ручное сжатие пересекается откатом до его upto", () => {
  assert.equal(
    shouldInvalidateCompaction({ checkpointUpto: null, compactionUpto: 80 }, 49),
    true,
  );
  assert.equal(
    shouldInvalidateCompaction({ checkpointUpto: null, compactionUpto: 80 }, 80),
    false,
  );
});

test("без сжатия сбрасывать нечего", () => {
  assert.equal(shouldInvalidateCompaction({}, 1), false);
});
