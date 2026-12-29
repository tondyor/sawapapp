import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset, rowsOf } from "./helpers/tgcloud-sandbox.js";

const base = { jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", eventSeq: 0, status: "running" };
const conv = { id: 2, tgId: 1, deletingAt: null };
const event = (seq, type = "progress", text = "текст") => ({
  jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", seq,
  eventId: `a:${seq}`, type, text,
});

test("события фиксируются последовательно и подтверждаются после записи", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [base], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    assert.deepEqual(await ingestJobEvents({ events: [event(2)] }), { acknowledged: [], discarded: [] });
    assert.deepEqual(await ingestJobEvents({ events: [event(1), event(2, "final", "готово")] }),
      { acknowledged: ["a:1", "a:2"], discarded: [] });
    const job = rowsOf(state, "jobs")[0];
    assert.equal(job.answerText, "готово");
    assert.equal(job.eventSeq, 2);
    assert.equal(job.status, "result_ready");
    assert.deepEqual(await ingestJobEvents({ events: [event(2, "final")] }),
      { acknowledged: ["a:2"], discarded: [] });
  } finally { sandbox.cleanup(); }
});

test("чужой владелец, диалог и устаревшая попытка не меняют задание", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [base], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    for (const change of [{ tgId: 3 }, { conversationId: 4 }, { attemptId: "old", eventId: "old:1" }]) {
      const e = { ...event(1), ...change };
      assert.deepEqual(await ingestJobEvents({ events: [e] }), { acknowledged: [], discarded: [e.eventId] });
    }
    assert.deepEqual(rowsOf(state, "jobs")[0], base);
  } finally { sandbox.cleanup(); }
});

test("параллельные копии не перезаписывают финал", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [base], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    await Promise.all([ingestJobEvents({ events: [event(1, "final", "финал")] }),
      ingestJobEvents({ events: [event(1, "final", "финал")] })]);
    assert.equal(rowsOf(state, "jobs")[0].answerText, "финал");
    assert.equal(rowsOf(state, "jobs")[0].eventSeq, 1);
  } finally { sandbox.cleanup(); }
});

test("некорректное событие закрывает попытку с ошибкой без вечного ожидания seq", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [base], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    const invalid = { ...event(1, "ask"), ask: { questions: [] } };
    assert.deepEqual(await ingestJobEvents({ events: [invalid, event(2, "final")] }),
      { acknowledged: ["a:1"], discarded: ["a:2"] });
    assert.equal(rowsOf(state, "jobs")[0].status, "result_ready");
    assert.equal(rowsOf(state, "jobs")[0].error, "Некорректное событие задания");
  } finally { sandbox.cleanup(); }
});

test("удаляемый диалог не принимает события", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [base], conversations: [{ ...conv, deletingAt: 1 }] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    assert.deepEqual(await ingestJobEvents({ events: [event(1)] }), { acknowledged: [], discarded: ["a:1"] });
    assert.deepEqual(rowsOf(state, "jobs")[0], base);
  } finally { sandbox.cleanup(); }
});

test("финальное событие не превышает зарезервированный бюджет", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ jobs: [{...base, finalReserveBytes:100}], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    assert.deepEqual(await ingestJobEvents({ events: [event(1,"final","x".repeat(200))] }),
      { acknowledged:["a:1"],discarded:[] });
    assert.equal(rowsOf(state,"jobs")[0].error,"OUTPUT_TOO_LARGE");
    assert.equal(rowsOf(state,"jobs")[0].status,"result_ready");
  } finally { sandbox.cleanup(); }
});
