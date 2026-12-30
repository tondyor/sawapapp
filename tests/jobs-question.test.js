import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

test("ответ атомарно привязан к владельцу, попытке, nonce и времени карточки", async () => {
  const sandbox = await createSandbox(), db = new DatabaseSync(":memory:");
  try {
    const { ANSWER_QUESTION_SQL } = await sandbox.import("lib/jobQuestion.js");
    db.exec(`CREATE TABLE conversations(id INTEGER,tg_id INTEGER,deleting_at INTEGER);
      CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,attempt_id TEXT,status TEXT,question TEXT,updated_at INTEGER);
      INSERT INTO conversations VALUES(2,1,NULL);
      INSERT INTO jobs VALUES('j',1,2,'a','waiting_question','{"nonce":"n","state":"asked","storedAt":100}',0);`);
    const stmt = db.prepare(ANSWER_QUESTION_SQL);
    const p = { jobId:"j",tgId:1,conversationId:2,attemptId:"a",nonce:"n",answers:'[{"selected":"yes"}]',now:200,cutoff:0 };
    assert.equal(stmt.run({ ...p,tgId:9 }).changes,0);
    assert.equal(stmt.run({ ...p,nonce:"old" }).changes,0);
    assert.equal(stmt.run({ ...p,cutoff:100 }).changes,0);
    assert.equal(stmt.run(p).changes,1);
    const q = JSON.parse(db.prepare("SELECT question FROM jobs").get().question);
    assert.equal(q.state,"answered");
    assert.equal(q.nonce,"n");
    assert.deepEqual(q.answers,[{selected:"yes"}]);
    assert.equal(stmt.run(p).changes,0);
  } finally { db.close(); sandbox.cleanup(); }
});

// Этап 6: «Отмена» на живой карточке вопросов останавливает задание.

async function questionSandbox() {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.prepare("INSERT INTO conversations(id,tg_id,history_version) VALUES(2,1,4)").run();
  db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,job_id) VALUES(7,1,2,'user','вопрос','cj')").run();
  const job = (over = {}) => {
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,turn_id,status,history_version,input_message_id,attempt_id,question,answer_text,created_at,updated_at,request_snapshot,input_snapshot)
      VALUES(?,1,2,?,? ,4,7,?, ?, ?,?,?,'{}','{}')`)
      .run(over.jobId ?? "cjob1", over.turnId ?? "cturn1", over.status ?? "waiting_question", over.attemptId ?? "a1",
        JSON.stringify(over.question ?? { state: "asked", nonce: "n1", askedAt: Date.now(),
          questions: [{ question: "Продолжить?", options: [{ label: "Да" }, { label: "Нет" }] }] }),
        over.answerText ?? null, Date.now() - 3000, Date.now());
  };
  return { box, db, job };
}

test("cancelAsk по turnId задания помечает вопрос cancelled и останавливает задание", async () => {
  const { box, db, job } = await questionSandbox();
  try {
    job();
    const { cancelAsk } = await box.load("lib/agent/turn.js");
    const r = await cancelAsk({ turnId: "cturn1", tgId: 1 });
    assert.equal(r.ok, true);
    assert.equal(r.status, "stopped");
    const row = db.prepare("SELECT status,question FROM jobs WHERE job_id='cjob1'").get();
    assert.equal(row.status, "stopped");
    const q = JSON.parse(row.question);
    assert.equal(q.state, "cancelled", "вопрос помечен отменённым");
    // Повторная отмена безвредна.
    const again = await cancelAsk({ turnId: "cturn1", tgId: 1 });
    assert.equal(again.ok, true);
  } finally { box.cleanup(); }
});

test("cancelAskForConversation находит задание диалога", async () => {
  const { box, db, job } = await questionSandbox();
  try {
    job({ jobId: "cjob2", turnId: "cturn2" });
    const { cancelAskForConversation } = await box.load("lib/agent/turn.js");
    const r = await cancelAskForConversation({ conversationId: 2, tgId: 1 });
    assert.equal(r.ok, true);
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='cjob2'").get().status, "stopped");
    assert.equal(JSON.parse(db.prepare("SELECT question FROM jobs WHERE job_id='cjob2'").get().question).state, "cancelled");
  } finally { box.cleanup(); }
});

test("отменённый вопрос не возвращается карточкой", async () => {
  const { box, db, job } = await questionSandbox();
  try {
    job({ jobId: "cjob3", turnId: "cturn3", status: "stopped", attemptId: null,
      question: { state: "cancelled", nonce: "n1", askedAt: Date.now(),
        questions: [{ question: "Продолжить?", options: [{ label: "Да" }] }] } });
    db.prepare("INSERT INTO turns(turn_id,tg_id,conversation_id,status) VALUES('cturn3',1,2,'stopped')").run();
    // cancelAskForConversation по cancelled-карточке ничего не меняет и не падает.
    const { cancelAskForConversation } = await box.load("lib/agent/turn.js");
    const r = await cancelAskForConversation({ conversationId: 2, tgId: 1 });
    assert.equal(r.ok, true);
    const q = JSON.parse(db.prepare("SELECT question FROM jobs WHERE job_id='cjob3'").get().question);
    assert.equal(q.state, "cancelled", "состояние не перезаписано");
  } finally { box.cleanup(); }
});
