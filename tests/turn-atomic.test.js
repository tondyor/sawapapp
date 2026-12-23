// Атомарность серверных ходов (Этап A):
// 1) CAS по stage и по терминальному статусу: параллельные sweep/advance
//    финализируют ход ровно один раз (одно сообщение, один sendFinal/трасса);
// 2) stopTurn с частичным текстом отменяет генерацию на телефоне (/cancel);
// 3) deleteConversation удаляет ходы диалога и отменяет активную генерацию.
// Тестируются РЕАЛЬНЫЕ модули tgcloud (turn.js/chain.js/deleteConversation.js
// + chat.js/chatDraft.js/relay.js) на in-memory шиме "sdk".
import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  createSandbox,
  reset,
  rowsOf,
  apiCalls,
  fetchCalls,
} from "./helpers/tgcloud-sandbox.js";

const sandbox = await createSandbox();
after(() => sandbox.cleanup());

const turnMod = await sandbox.import("lib/agent/turn.js");
const chainMod = await sandbox.import("lib/agent/chain.js");
const deleteConversation = (await sandbox.import("endpoints/deleteConversation.js")).default;
const { sweepTurns, stopTurn } = turnMod;
const { advanceTurn } = chainMod;

const NOW = Date.now();
const TG = 42;
const TID = "turn-a1";

function seed(tables) {
  return reset(tables);
}

function chatTurn(over = {}) {
  return {
    turnId: TID,
    conversationId: 1,
    tgId: TG,
    status: "generating",
    question: "Привет",
    answerText: "",
    answerDone: false,
    answerMessageId: null,
    llmPending: "chat",
    llmCtx: {
      nonce: "n1",
      kind: "chat",
      startedAt: NOW,
      model: "z-ai/glm-5.3-flash",
      effort: "high",
    },
    llmSentAt: NOW,
    updatedAt: NOW,
    createdAt: NOW,
    ...over,
  };
}

const CONVS = [{ id: 1, tgId: TG, title: "Тест" }];
const RELAY_OK = [{ key: "PHONE_RELAY_URL", value: "https://phone.test" }];

test("два параллельных sweepTurns финализируют result_ready-ход ровно один раз", async () => {
  const state = seed({
    conversations: CONVS,
    turns: [
      chatTurn({
        answerText: "Готовый ответ",
        llmCtx: {
          nonce: "n1",
          kind: "chat",
          startedAt: NOW,
          stage: "result_ready",
          result: { content: "Готовый ответ" },
        },
      }),
    ],
  });
  await Promise.all([sweepTurns({ tgId: TG }), sweepTurns({ tgId: TG })]);
  const msgs = rowsOf(state, "messages");
  assert.equal(msgs.length, 1, `ответов в ленте: ${msgs.length}`);
  assert.equal(msgs[0].role, "assistant");
  assert.equal(msgs[0].content, "Готовый ответ");
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.status, "done");
  assert.equal(turn.answerMessageId, msgs[0].id);
  assert.equal(apiCalls(state, "sendRichMessage").length, 1);
});

test("два параллельных advanceTurn пишут финал одним сообщением", async () => {
  const state = seed({
    conversations: CONVS,
    turns: [
      chatTurn({
        answerText: "Готовый ответ",
        llmCtx: {
          nonce: "n1",
          kind: "chat",
          startedAt: NOW,
          stage: "result_ready",
          result: { content: "Готовый ответ" },
        },
      }),
    ],
  });
  const args = { turnId: TID, tgId: TG, nonce: "n1", kind: "chat", result: { content: "Готовый ответ" }, error: null };
  await Promise.allSettled([advanceTurn(args), advanceTurn(args)]);
  const msgs = rowsOf(state, "messages");
  assert.equal(msgs.length, 1, `ответов в ленте: ${msgs.length}`);
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.status, "done");
  assert.equal(turn.answerMessageId, msgs[0].id);
  assert.equal(apiCalls(state, "sendRichMessage").length, 1);
});

test("два параллельных advanceTurn с ошибкой сохраняют трассу один раз", async () => {
  const state = seed({
    conversations: CONVS,
    turns: [
      chatTurn({
        llmCtx: { nonce: "n1", kind: "chat", startedAt: NOW, thinking: "Размышлял" },
      }),
    ],
  });
  const args = { turnId: TID, tgId: TG, nonce: "n1", kind: "chat", result: null, error: "NVIDIA API 500: boom" };
  await Promise.allSettled([advanceTurn(args), advanceTurn(args)]);
  const msgs = rowsOf(state, "messages");
  assert.equal(msgs.length, 1, `трасс в ленте: ${msgs.length}`);
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.status, "error");
  assert.equal(msgs[0].meta?.trace, "error");
});

test("параллельные sweepTurns при недоступном релее закрывают ход одной трассой", async () => {
  const state = seed({
    conversations: CONVS,
    settings: [{ key: "RELAY_LAST_SEEN", value: String(NOW - 600000) }],
    turns: [
      chatTurn({
        llmCtx: { nonce: "n1", kind: "chat", startedAt: NOW, thinking: "Думал" },
        llmSentAt: NOW - 300000,
        updatedAt: NOW - 300000,
      }),
    ],
  });
  await Promise.all([sweepTurns({ tgId: TG }), sweepTurns({ tgId: TG })]);
  const msgs = rowsOf(state, "messages");
  assert.equal(msgs.length, 1, `трасс в ленте: ${msgs.length}`);
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.status, "error");
});

test("stopTurn с частичным текстом отменяет генерацию на телефоне", async () => {
  const state = seed({
    conversations: CONVS,
    settings: RELAY_OK,
    turns: [chatTurn({ answerText: "Часть ответа" })],
  });
  const r = await stopTurn({ turnId: TID, tgId: TG });
  assert.equal(r.status, "stopped");
  assert.equal(r.saved, true);
  const cancels = fetchCalls(state, "/cancel");
  assert.equal(cancels.length, 1, `вызовов /cancel: ${cancels.length}`);
  assert.equal(JSON.parse(cancels[0].init.body).turnId, TID);
  const turn = rowsOf(state, "turns")[0];
  assert.equal(turn.status, "stopped");
  assert.equal(rowsOf(state, "messages").length, 1);
});

test("параллельные stopTurn сохраняют частичный текст одним сообщением", async () => {
  const state = seed({
    conversations: CONVS,
    settings: RELAY_OK,
    turns: [chatTurn({ answerText: "Часть ответа" })],
  });
  await Promise.allSettled([
    stopTurn({ turnId: TID, tgId: TG }),
    stopTurn({ turnId: TID, tgId: TG }),
  ]);
  const msgs = rowsOf(state, "messages");
  assert.equal(msgs.length, 1, `сообщений в ленте: ${msgs.length}`);
  assert.equal(rowsOf(state, "turns")[0].status, "stopped");
  assert.equal(fetchCalls(state, "/cancel").length, 1, `вызовов /cancel: ${fetchCalls(state, "/cancel").length}`);
});

test("deleteConversation удаляет ходы диалога и отменяет активную генерацию", async () => {
  const state = seed({
    conversations: [
      { id: 1, tgId: TG, title: "A" },
      { id: 2, tgId: TG, title: "B" },
    ],
    messages: [
      { id: 10, tgId: TG, conversationId: 1, role: "user", content: "вопрос" },
      { id: 11, tgId: TG, conversationId: 2, role: "user", content: "другой" },
    ],
    message_files: [
      { id: 1, messageId: 10, tgId: TG, idx: 0, kind: "file", name: "a.txt", mime: "text/plain", size: 1, text: "x" },
    ],
    settings: RELAY_OK,
    turns: [
      chatTurn({ turnId: "turn-active" }),
      chatTurn({ turnId: "turn-done1", status: "done", llmPending: null, answerDone: true }),
      chatTurn({ turnId: "turn-other", conversationId: 2, llmCtx: { nonce: "nb", kind: "chat" } }),
    ],
  });
  const r = await deleteConversation({ conversationId: 1 }, { initData: { user: { id: TG } } });
  assert.equal(r.ok, true);
  // Активная генерация диалога отменена на телефоне.
  const cancels = fetchCalls(state, "/cancel");
  assert.equal(cancels.length, 1, `вызовов /cancel: ${cancels.length}`);
  assert.equal(JSON.parse(cancels[0].init.body).turnId, "turn-active");
  // Ходы диалога удалены, чужие ходы не тронуты.
  const turnIds = rowsOf(state, "turns").map((t) => t.turnId).sort();
  assert.deepEqual(turnIds, ["turn-other"]);
  // Сообщения, файлы и сам диалог удалены; чужой диалог цел.
  assert.deepEqual(rowsOf(state, "messages").map((m) => m.id), [11]);
  assert.equal(rowsOf(state, "messageFiles").length, 0);
  assert.deepEqual(rowsOf(state, "conversations").map((c) => c.id), [2]);
});
