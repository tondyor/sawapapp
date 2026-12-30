import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset, rowsOf } from "./helpers/tgcloud-sandbox.js";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 2: финальное сообщение ответа несёт полные метаданные через buildMeta:
// модель, уровень рассуждений, токены, длительность, размышления и вопросы.

const base = { jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", eventSeq: 0, status: "running" };
const conv = { id: 2, tgId: 1, deletingAt: null };

test("финал вливает отвеченный вопрос задания в result.ask", async () => {
  const sandbox = await createSandbox();
  try {
    const question = { state: "answered", nonce: "n1", askedAt: 5, answeredAt: 9,
      questions: [{ question: "Какой вариант?", options: [{ label: "А" }, { label: "Б" }] }],
      answers: [{ selected: "Б" }] };
    const state = reset({ jobs: [{ ...base, question }], conversations: [conv] });
    const { ingestJobEvents } = await sandbox.import("lib/jobIngest.js");
    const reply = await ingestJobEvents({ events: [{ jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", seq: 1,
      eventId: "a:1", type: "final", text: "готово", thinking: "мысли", result: { content: "готово", usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } } }] });
    assert.deepEqual(reply, { acknowledged: ["a:1"], discarded: [] });
    const job = rowsOf(state, "jobs")[0];
    assert.equal(job.status, "result_ready");
    assert.equal(job.question, null);
    assert.equal(job.result.ask.state, "answered");
    assert.deepEqual(job.result.ask.answers, [{ selected: "Б" }]);
    assert.equal(job.result.usage.total_tokens, 13);
  } finally { sandbox.cleanup(); }
});

async function metaSandbox(job) {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.prepare("INSERT INTO conversations(id,tg_id,history_version) VALUES(2,1,4)").run();
  db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,job_id) VALUES(7,1,2,'user','вопрос',?)").run(job.jobId);
  const cols = ["job_id","tg_id","conversation_id","turn_id","status","error","history_version","input_message_id",
    "answer_text","created_at","updated_at","request_snapshot","input_snapshot","result"];
  const values = [job.jobId, job.tgId, job.conversationId, job.turnId, job.status, job.error, job.historyVersion,
    job.inputMessageId, job.answerText, job.createdAt, job.updatedAt,
    JSON.stringify(job.requestSnapshot), JSON.stringify(job.inputSnapshot), JSON.stringify(job.result)];
  db.prepare(`INSERT INTO jobs(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...values);
  db.prepare("INSERT INTO turns(turn_id,tg_id,conversation_id,status) VALUES(?,1,2,'generating')").run(job.turnId);
  const { finalizeJob } = await box.load("lib/jobFinalize.js");
  return { box, db, finalizeJob };
}

test("finalizeJob строит полные метаданные ответа из задания", async () => {
  const startedAt = Date.now() - 5000;
  const { box, db, finalizeJob } = await metaSandbox({
    jobId: "j", tgId: 1, conversationId: 2, turnId: "t", status: "result_ready", error: null,
    historyVersion: 4, inputMessageId: 7, answerText: "готовый ответ", createdAt: startedAt, updatedAt: Date.now(),
    requestSnapshot: { request: { text: "вопрос" }, delivery: "miniapp" },
    inputSnapshot: { payload: { model: "m1", opts: { reasoningEffort: "high" } } },
    result: {
      content: "готовый ответ", thinking: "мысли",
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
      ask: { state: "answered", askedAt: 5, answeredAt: 9,
        questions: [{ question: "Какой вариант?", options: [{ label: "А" }, { label: "Б" }] }],
        answers: [{ selected: "Б" }] },
    },
  });
  try {
    const r = await finalizeJob({ jobId: "j", tgId: 1, conversationId: 2 });
    assert.equal(r.linked, true);
    const msg = db.prepare("SELECT content,meta FROM messages WHERE role='assistant'").get();
    assert.ok(msg, "финальное сообщение вставлено");
    assert.equal(msg.content, "готовый ответ");
    const meta = JSON.parse(msg.meta);
    assert.equal(meta.model, "m1");
    assert.equal(meta.reasoningEffort, "high");
    assert.deepEqual(meta.tokens, { prompt: 10, completion: 3, total: 13 });
    assert.ok(meta.latencyMs >= 5000, "длительность хода записана");
    assert.equal(meta.thinking, "мысли");
    assert.equal(meta.ask.state, "answered");
    assert.deepEqual(meta.ask.answers, [{ selected: "Б" }]);
    // Повтор финализации не создаёт дубль и не портит сообщение.
    await finalizeJob({ jobId: "j", tgId: 1, conversationId: 2 });
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 1);
    const again = JSON.parse(db.prepare("SELECT meta FROM messages WHERE role='assistant'").get().meta);
    assert.equal(again.model, "m1");
  } finally { box.cleanup(); }
});

test("пустой финал завершает ход ошибкой без пустого сообщения", async () => {
  const { box, db, finalizeJob } = await metaSandbox({
    jobId: "j3", tgId: 1, conversationId: 2, turnId: "t3", status: "result_ready", error: null,
    historyVersion: 4, inputMessageId: 7, answerText: "   ", createdAt: Date.now() - 1000, updatedAt: Date.now(),
    requestSnapshot: { request: { text: "вопрос" }, delivery: "miniapp" },
    inputSnapshot: { payload: { model: "m3", opts: {} } },
    result: { content: "  " },
  });
  try {
    await finalizeJob({ jobId: "j3", tgId: 1, conversationId: 2 });
    const job = db.prepare("SELECT status,error FROM jobs").get();
    assert.equal(job.status, "error");
    assert.ok(job.error, "задание с пустым ответом помечено ошибкой");
    const turn = db.prepare("SELECT status,error FROM turns").get();
    assert.equal(turn.status, "error");
    assert.match(turn.error, /Ответ не получен/);
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 0, "пустого сообщения нет");
    // Финал с текстом, но без thinking — по-прежнему сохраняется.
  } finally { box.cleanup(); }
});

test("финал с thinking, но без текста — трасса сохраняет размышления, пустого сообщения нет", async () => {
  const { box, db, finalizeJob } = await metaSandbox({
    jobId: "j4", tgId: 1, conversationId: 2, turnId: "t4", status: "result_ready", error: null,
    historyVersion: 4, inputMessageId: 7, answerText: "   ", createdAt: Date.now() - 1000, updatedAt: Date.now(),
    requestSnapshot: { request: { text: "вопрос" }, delivery: "miniapp" },
    inputSnapshot: { payload: { model: "m4", opts: { reasoningEffort: "low" } } },
    result: { content: "   ", thinking: "модель размышляла" },
  });
  try {
    await finalizeJob({ jobId: "j4", tgId: 1, conversationId: 2 });
    const job = db.prepare("SELECT status,error FROM jobs").get();
    assert.equal(job.status, "error");
    // Пустого финального сообщения нет, но размышления не выбрасываются —
    // они сохраняются трассой хода (как saveTurnTrace старого потока).
    const trace = db.prepare("SELECT content,meta FROM messages WHERE role='assistant'").get();
    assert.ok(trace, "трасса с размышлениями сохранена");
    assert.equal(trace.content, "", "пробельный контент обрезается до пустой строки");
    const meta = JSON.parse(trace.meta);
    assert.equal(meta.trace, "error");
    assert.equal(meta.thinking, "модель размышляла");
    assert.equal(meta.model, "m4");
    assert.match(meta.error, /Ответ не получен/);
    // Повтор не создаёт дубль.
    await finalizeJob({ jobId: "j4", tgId: 1, conversationId: 2 });
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 1);
  } finally { box.cleanup(); }
});

test("finalizeJob без usage и вопросов пишет метаданные с null-полями", async () => {
  const { box, db, finalizeJob } = await metaSandbox({
    jobId: "j2", tgId: 1, conversationId: 2, turnId: "t2", status: "result_ready", error: null,
    historyVersion: 4, inputMessageId: 7, answerText: "короткий ответ", createdAt: Date.now() - 1000, updatedAt: Date.now(),
    requestSnapshot: { request: { text: "вопрос" }, delivery: "miniapp" },
    inputSnapshot: { payload: { model: "m2", opts: { reasoningEffort: "low" } } },
    result: { content: "короткий ответ" },
  });
  try {
    const r = await finalizeJob({ jobId: "j2", tgId: 1, conversationId: 2 });
    assert.equal(r.linked, true);
    const meta = JSON.parse(db.prepare("SELECT meta FROM messages WHERE role='assistant'").get().meta);
    assert.equal(meta.model, "m2");
    assert.equal(meta.tokens, null);
    assert.equal(meta.ask, undefined);
    assert.equal(meta.thinking, null);
    assert.equal(meta.reasoningEffort, "low");
  } finally { box.cleanup(); }
});
