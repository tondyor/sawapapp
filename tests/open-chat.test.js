import test from "node:test";
import assert from "node:assert/strict";
import {
  openConversationHistory,
  resolveOpenSync,
  mergeFinalIntoHistory,
} from "../src/lib/openChat.js";
import { applyStopResponse } from "../src/lib/turnControl.js";

// Этап 5: кнопка «Стоп» не зависает — stopPending переводит ход в
// «Останавливаю…», подтверждённый останов убирает ход из ленты.

test("stopPending оставляет ход в состоянии stopping без удалений", () => {
  const turnMap = { "11": { turnId: "t1", status: "generating", answerText: "" } };
  const { turnMap: next, confirmed } = applyStopResponse(turnMap, "11", { status: "generating", stopPending: true });
  assert.equal(confirmed, false);
  assert.equal(next["11"].status, "stopping");
  assert.equal(next["11"].turnId, "t1");
  // Исходный словарь не мутируется.
  assert.equal(turnMap["11"].status, "generating");
});

test("подтверждённая остановка убирает ход; другой чат не трогается", () => {
  const turnMap = { "11": { turnId: "t1", status: "generating" }, "22": { turnId: "t2", status: "generating" } };
  const { turnMap: next, confirmed } = applyStopResponse(turnMap, "11", { status: "stopped", saved: true });
  assert.equal(confirmed, true);
  assert.equal(next["11"], undefined);
  assert.equal(next["22"].turnId, "t2");
});

test("done/error ответы тоже терминальны; пустой ответ не роняет", () => {
  const { confirmed: doneConfirmed } = applyStopResponse({ "1": {} }, "1", { status: "done" });
  const { confirmed: errConfirmed } = applyStopResponse({ "1": {} }, "1", { status: "error" });
  const { confirmed: noneConfirmed } = applyStopResponse({}, "1", undefined);
  assert.equal(doneConfirmed, true);
  assert.equal(errConfirmed, true);
  assert.equal(noneConfirmed, false);
});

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
