import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 2+3: при ошибке и остановке задания частичный текст, размышления и
// вопросы сохраняются в ленту как трасса с полными метаданными; пустышки
// ленту не засоряют; повторы не создают дублей.

async function errorSandbox(job, withInput = true) {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.prepare("INSERT INTO conversations(id,tg_id,history_version) VALUES(2,1,4)").run();
  if (withInput)
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,job_id) VALUES(7,1,2,'user','вопрос',?)").run(job.jobId);
  const cols = ["job_id","tg_id","conversation_id","turn_id","status","error","history_version","input_message_id",
    "answer_text","created_at","updated_at","request_snapshot","input_snapshot","result","question"];
  const values = [job.jobId, job.tgId, job.conversationId, job.turnId, job.status, job.error, job.historyVersion,
    job.inputMessageId ?? null, job.answerText ?? null, job.createdAt ?? Date.now() - 4000, job.updatedAt ?? Date.now(),
    JSON.stringify(job.requestSnapshot ?? { request: { text: "вопрос" }, delivery: "miniapp" }),
    JSON.stringify(job.inputSnapshot ?? { payload: { model: "m1", opts: { reasoningEffort: "high" } } }),
    JSON.stringify(job.result ?? null), job.question ? JSON.stringify(job.question) : null];
  db.prepare(`INSERT INTO jobs(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...values);
  db.prepare("INSERT INTO turns(turn_id,tg_id,conversation_id,status) VALUES(?,1,2,'generating')").run(job.turnId);
  const { finalizeJob } = await box.load("lib/jobFinalize.js");
  return { box, db, finalizeJob };
}

test("ошибка задания сохраняет частичный текст и размышления как трассу", async () => {
  const { box, db, finalizeJob } = await errorSandbox({
    jobId: "e1", tgId: 1, conversationId: 2, turnId: "et1", status: "result_ready",
    error: "NVIDIA API 504 gateway timeout", historyVersion: 4, inputMessageId: 7,
    answerText: "начало ответа", result: { thinking: "шаги мысли" },
  });
  try {
    const r = await finalizeJob({ jobId: "e1", tgId: 1, conversationId: 2 });
    assert.equal(r.linked, false, "ошибка не связывает финал");
    const job = db.prepare("SELECT status FROM jobs").get();
    assert.equal(job.status, "error");
    const msg = db.prepare("SELECT content,meta FROM messages WHERE role='assistant'").get();
    assert.ok(msg, "трасса сохранена");
    assert.equal(msg.content, "начало ответа");
    const meta = JSON.parse(msg.meta);
    assert.equal(meta.trace, "error");
    assert.match(meta.error, /504/);
    assert.equal(meta.thinking, "шаги мысли");
    assert.equal(meta.model, "m1");
    assert.equal(meta.reasoningEffort, "high");
    const turn = db.prepare("SELECT status,answer_message_id FROM turns").get();
    assert.equal(turn.status, "error");
    assert.ok(turn.answer_message_id, "ход связан с трассой");
    // Повтор финализации не создаёт дубль.
    await finalizeJob({ jobId: "e1", tgId: 1, conversationId: 2 });
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 1);
  } finally { box.cleanup(); }
});

test("ошибка без частичного текста, размышлений и вопросов не пишет в ленту", async () => {
  const { box, db, finalizeJob } = await errorSandbox({
    jobId: "e2", tgId: 1, conversationId: 2, turnId: "et2", status: "result_ready",
    error: "поломка", historyVersion: 4, inputMessageId: 7, answerText: null, result: null,
  });
  try {
    await finalizeJob({ jobId: "e2", tgId: 1, conversationId: 2 });
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 0, "пустышек нет");
  } finally { box.cleanup(); }
});

test("ошибка после истёкшего вопроса сохраняет вопросы в трассе", async () => {
  const { box, db, finalizeJob } = await errorSandbox({
    jobId: "e3", tgId: 1, conversationId: 2, turnId: "et3", status: "result_ready",
    error: "QUESTION_TIMEOUT", historyVersion: 4, inputMessageId: 7, answerText: null, result: null,
    question: { state: "expired", nonce: "n1", askedAt: 5,
      questions: [{ question: "Какой вариант?", options: [{ label: "А" }] }] },
  });
  try {
    await finalizeJob({ jobId: "e3", tgId: 1, conversationId: 2 });
    const msg = db.prepare("SELECT content,meta FROM messages WHERE role='assistant'").get();
    assert.ok(msg, "трасса с вопросами сохранена");
    const meta = JSON.parse(msg.meta);
    assert.equal(meta.trace, "error");
    assert.equal(meta.ask.state, "expired");
    assert.match(meta.error, /Время ожидания|не получен/i);
  } finally { box.cleanup(); }
});

test("чужой владелец и отсутствующий вход не получают трассу", async () => {
  const { box, db, finalizeJob } = await errorSandbox({
    jobId: "e4", tgId: 9, conversationId: 2, turnId: "et4", status: "result_ready",
    error: "поломка", historyVersion: 4, inputMessageId: 7, answerText: "часть", result: null,
  }, false);
  try {
    await finalizeJob({ jobId: "e4", tgId: 9, conversationId: 2 });
    assert.equal(db.prepare("SELECT count(*) n FROM messages").get().n, 0);
  } finally { box.cleanup(); }
});

test("остановка сохраняет частичный ответ с метаданными и вопросом", async () => {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  try {
    db.prepare("INSERT INTO conversations(id,tg_id,history_version) VALUES(2,1,4)").run();
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,job_id) VALUES(7,1,2,'user','вопрос','s1')").run();
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,turn_id,status,error,history_version,input_message_id,
      answer_text,created_at,updated_at,request_snapshot,input_snapshot,result,question,attempt_id)
      VALUES('s1',1,2,'st1','running',NULL,4,7,'частичный тве',?,?,'{}','{}',?,
      '{"state":"asked","nonce":"n1","askedAt":5,"questions":[{"question":"Продолжить?","options":[{"label":"Да"}]}]}',NULL)`)
      .run(Date.now() - 3000, Date.now(), JSON.stringify({ thinking: "был стрим" }));
    db.prepare("INSERT INTO turns(turn_id,tg_id,conversation_id,status) VALUES('st1',1,2,'generating')").run();
    const { stopJob } = await box.load("lib/jobStop.js");
    const r = await stopJob({ turnId: "st1", tgId: 1 });
    assert.equal(r.status, "stopped");
    assert.equal(r.saved, true);
    const msg = db.prepare("SELECT content,meta FROM messages WHERE role='assistant'").get();
    assert.ok(msg);
    assert.equal(msg.content, "частичный тве");
    const meta = JSON.parse(msg.meta);
    assert.equal(meta.trace, "stopped");
    assert.equal(meta.thinking, "был стрим");
    assert.equal(meta.ask.state, "asked");
    // Повторная обработка остановленного задания (как в sweepTurns) не пишет лишнего.
    const turn = await box.load("lib/agent/turn.js");
    const job = db.prepare("SELECT * FROM jobs WHERE job_id='s1'").get();
    const changed = await turn.saveStoppedJobThinking(job, 1);
    assert.equal(changed, false, "meta уже записана — обновлений нет");
    assert.equal(JSON.parse(db.prepare("SELECT meta FROM messages WHERE role='assistant'").get().meta).trace, "stopped");
  } finally { box.cleanup(); }
});
