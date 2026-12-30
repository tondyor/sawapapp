import test from "node:test";
import assert from "node:assert/strict";
import {
  openConversationHistory,
  resolveOpenSync,
  mergeFinalIntoHistory,
} from "../src/lib/openChat.js";

// Этап 4: открытие чата грузит историю независимо от фонового опроса;
// сбой опроса не роняет открытие, а свежий финал не теряется при
// перезаписи ленты устаревшим снимком истории.

test("история применяется даже при неудачном фоновом опросе", async () => {
  const applied = [];
  let failed = 0;
  const result = await openConversationHistory({
    conversationId: 11,
    fetchHistory: async () => ({ conversationId: 11, messages: [{ id: 1, role: "user", content: "привет" }] }),
    isStale: () => false,
    onApply: hist => applied.push(hist),
    onError: () => { failed += 1; },
  });
  assert.equal(result.applied, true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].messages.length, 1);
  assert.equal(failed, 0);
});

test("сбой загрузки истории честно помечает открытие неудачным", async () => {
  const errors = [];
  const result = await openConversationHistory({
    conversationId: 11,
    fetchHistory: async () => { throw new Error("нет связи"); },
    isStale: () => false,
    onApply: () => assert.fail("не должно применяться"),
    onError: e => errors.push(e),
  });
  assert.equal(result.applied, false);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /нет связи/);
});

test("устаревшее открытие (переключение на другой чат) не применяет снимок", async () => {
  const applied = [];
  const result = await openConversationHistory({
    conversationId: 11,
    fetchHistory: async () => ({ conversationId: 11, messages: [] }),
    isStale: () => true,
    onApply: hist => applied.push(hist),
    onError: () => assert.fail("устаревание — не ошибка"),
  });
  assert.equal(result.applied, false);
  assert.equal(applied.length, 0);
});

test("resolveOpenSync: опрос не блокирует применение истории", () => {
  assert.deepEqual(resolveOpenSync({ synced: false }), { applyHistory: true, synced: false });
  assert.deepEqual(resolveOpenSync({ synced: true }), { applyHistory: true, synced: true });
  assert.deepEqual(resolveOpenSync({}), { applyHistory: true, synced: false });
});

test("финал, пришедший во время открытия, не теряется при применении истории", () => {
  const hist = { messages: [{ id: 1, role: "user", content: "вопрос" }] };
  const finals = new Map([
    ["turn-1", { id: 2, role: "assistant", content: "ответ", meta: { model: "m1" }, turnId: "turn-1", conversationId: 11 }],
  ]);
  const merged = mergeFinalIntoHistory(hist.messages, finals, 11);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].id, 2);
  assert.equal(merged[1].content, "ответ");
  // Дубликат по id не появляется.
  const withDuplicate = mergeFinalIntoHistory(
    [{ id: 1, role: "user", content: "вопрос" }, { id: 2, role: "assistant", content: "ответ" }],
    finals,
    11,
  );
  assert.equal(withDuplicate.length, 2);
  // Финал чужого диалога не примешивается.
  const foreign = mergeFinalIntoHistory(hist.messages, new Map([
    ["turn-2", { id: 3, role: "assistant", content: "чужое", turnId: "turn-2", conversationId: 99 }],
  ]), 11);
  assert.equal(foreign.length, 1);
});
