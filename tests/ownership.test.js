import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset, rowsOf, fetchCalls } from "./helpers/tgcloud-sandbox.js";
const sandbox = await createSandbox();
after(() => sandbox.cleanup());
const { getHistory, getConversationById, prepareTurn } = await sandbox.import("lib/chat.js");
const remove = (await sandbox.import("endpoints/deleteConversation.js")).default;
const conversations = [{ id: 1, tgId: 1, userId: 1, historyVersion: 0 }, { id: 2, tgId: 2, userId: 2, historyVersion: 0 }];
const users = [{ id: 1, tgId: 1 }, { id: 2, tgId: 2 }];
test("чужой диалог недоступен на уровне запроса", async () => {
  reset({ conversations, users });
  assert.equal(await getConversationById(2, 1), null);
  assert.deepEqual(await getHistory(2, 1), []);
  await assert.rejects(prepareTurn({ tgUser: { id: 1 }, conversationId: 2, text: "текст", jobId: "j" }));
});
test("история не выдаёт файл с чужим владельцем", async () => {
  reset({ conversations, users, messages: [{ id: 10, conversationId: 1, tgId: 1, role: "user", content: "текст" }], message_files: [{ id: 1, messageId: 10, tgId: 1, idx: 1, name: "свой.txt", kind: "file", text: "своё" }, { id: 2, messageId: 10, tgId: 2, idx: 2, name: "секрет.txt", kind: "file", text: "секрет" }] });
  const history = await getHistory(1, 1);
  assert.equal(history.length, 1);
  assert.equal(JSON.stringify(history).includes("секрет"), false);
  assert.equal(JSON.stringify(history).includes("свой.txt"), true);
});
test("идентификатор задания повторно использует сообщение, совпадение текста не объединяет задания", async () => {
  const state = reset({ conversations, users });
  const args = { tgUser: { id: 1 }, conversationId: 1, text: "текст" };
  const a = await prepareTurn({ ...args, jobId: "a" });
  const again = await prepareTurn({ ...args, jobId: "a" });
  const b = await prepareTurn({ ...args, jobId: "b" });
  assert.equal(a.userMessageId, again.userMessageId);
  assert.notEqual(a.userMessageId, b.userMessageId);
  assert.equal(rowsOf(state, "messages").length, 2);
});
test("удаление останавливает только свои ходы и сохраняет чужие записи", async () => {
  const state = reset({ conversations, users,
    messages: [{ id: 10, tgId: 1, conversationId: 1, role: "user" }, { id: 11, tgId: 2, conversationId: 1, role: "user", content: "чужое" }],
    turns: [{ turnId: "a", tgId: 1, conversationId: 1, status: "generating", llmCtx: { nonce: "n" } }, { turnId: "b", tgId: 2, conversationId: 1, status: "generating", llmCtx: { nonce: "x" } }],
    jobs: [{ jobId: "j", tgId: 1, conversationId: 1, status: "running" }, { jobId: "k", tgId: 2, conversationId: 1, status: "running" }],
    job_attempts: [{ attemptId: "a", tgId: 1, conversationId: 1 }, { attemptId: "b", tgId: 2, conversationId: 1 }],
    job_deliveries: [{ deliveryId: "a", tgId: 1, conversationId: 1 }, { deliveryId: "b", tgId: 2, conversationId: 1 }],
    settings: [{ key: "PHONE_RELAY_URL", value: "https://phone.trycloudflare.com" }],
  });
  await remove({ conversationId: 1 }, { initData: { user: { id: 1 } } });
  assert.deepEqual(rowsOf(state, "messages").map(x => x.id), [11]);
  assert.deepEqual(rowsOf(state, "turns").map(x => x.turnId), ["b"]);
  assert.equal(rowsOf(state, "jobs").find(x => x.jobId === "j"), undefined);
  assert.deepEqual(rowsOf(state, "job_attempts").find(x => x.attemptId === "a"), { attemptId: "a", tgId: null, conversationId: null, jobId: null, state: "deleted" });
  assert.equal(rowsOf(state, "job_attempts").find(x => x.attemptId === "b").tgId, 2);
  assert.deepEqual(rowsOf(state, "job_deliveries").map(x => x.deliveryId), ["b"]);
  assert.equal(rowsOf(state, "jobs").find(x => x.jobId === "k").status, "running");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCalls(state, "/cancel")[0].decryptedBody.nonce, "n");
});

test("отмена задания отправляет идентификаторы и очищает техническую запись", async () => {
  const state = reset({ conversations, users,
    jobs: [{ jobId: "job", attemptId: "attempt", tgId: 1, conversationId: 1, status: "running", inputSnapshot: { secret: "private" } }],
    job_attempts: [{ attemptId: "attempt", jobId: "job", tgId: 1, conversationId: 1, state: "running" }],
    settings: [{ key: "PHONE_RELAY_URL", value: "https://phone.trycloudflare.com" }],
  });
  await remove({ conversationId: 1 }, { initData: { user: { id: 1 } } });
  assert.deepEqual(fetchCalls(state, "/cancel")[0].decryptedBody, { jobId: "job", attemptId: "attempt" });
  assert.deepEqual(rowsOf(state, "job_attempts")[0], { attemptId: "attempt", jobId: null, tgId: null, conversationId: null, state: "deleted" });
  assert.equal(rowsOf(state, "jobs").length, 0);
});

test("ошибка сети оставляет обезличенную отмену для повтора", async () => {
  const state = reset({ conversations, users,
    jobs: [{ jobId: "job", attemptId: "attempt", tgId: 1, conversationId: 1, status: "stopped" }],
    job_attempts: [{ attemptId: "attempt", jobId: "job", tgId: 1, conversationId: 1, state: "running" }],
  });
  await remove({ conversationId: 1 }, { initData: { user: { id: 1 } } });
  assert.deepEqual(rowsOf(state, "job_attempts")[0], { attemptId: "attempt", jobId: "job", tgId: null, conversationId: null, state: "cancel_pending" });
  assert.equal(rowsOf(state, "jobs").length, 0);
});
