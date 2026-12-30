import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

// Этап 9: каждый новый оператор очереди фильтруется по владельцу и диалогу.
// Матрица: чужой владелец/диалог/версия истории — ноль изменений.

const SCHEMA = `CREATE TABLE conversations(id INTEGER,tg_id INTEGER,deleting_at INTEGER,history_version INTEGER,title TEXT,updated_at INTEGER);
  CREATE TABLE messages(id INTEGER PRIMARY KEY,tg_id INTEGER,conversation_id INTEGER,role TEXT,content TEXT,meta TEXT,job_id TEXT,created_at INTEGER);
  CREATE UNIQUE INDEX msg_job_role ON messages(job_id,role);
  CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,turn_id TEXT,status TEXT,error TEXT,
    history_version INTEGER,input_message_id INTEGER,answer_text TEXT,answer_message_id INTEGER,attempt_id TEXT,question TEXT,
    request_snapshot TEXT,input_snapshot TEXT,result TEXT,created_at INTEGER,updated_at INTEGER,stop_requested INTEGER);
  CREATE TABLE turns(turn_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,answer_text TEXT,answer_done INTEGER,answer_message_id INTEGER,error TEXT,updated_at INTEGER);
  CREATE TABLE job_deliveries(delivery_id TEXT PRIMARY KEY,job_id TEXT UNIQUE,tg_id INTEGER,conversation_id INTEGER,draft_id INTEGER,state TEXT,attempts INTEGER,next_attempt_at INTEGER,updated_at INTEGER);`;

async function ops() {
  const sandbox = await createSandbox();
  return {
    sandbox,
    ...(await sandbox.import("lib/conversationActivity.js")),
    ...(await sandbox.import("lib/jobStop.js")),
    ...(await sandbox.import("lib/jobFinalize.js")),
    ...(await sandbox.import("lib/jobQuestion.js")),
  };
}

function seedForeign(db) {
  db.exec(SCHEMA);
  db.exec(`INSERT INTO conversations VALUES(2,1,NULL,4,NULL,100);
    INSERT INTO messages VALUES(7,1,2,'user','вопрос',NULL,'own',100);
    INSERT INTO jobs VALUES('own',1,2,'own-turn','running',NULL,4,7,'частичный',NULL,'att',
      '{"state":"asked","nonce":"n","questions":[{"question":"q","options":[{"label":"Да"}]}]}',
      '{"delivery":"miniapp"}','{}','{"thinking":"мысли"}',100,100,0);
    INSERT INTO turns VALUES('own-turn',1,2,'generating','частичный',0,NULL,NULL,100);`);
}

test("чужой владелец не получает ни одной записи от новых операторов очереди", async () => {
  const o = await ops();
  const db = new DatabaseSync(":memory:");
  try {
    seedForeign(db);
    const foreign = { conversationId: 2, tgId: 999 };
    const now = 200;
    // Активность и автоназвание.
    assert.equal(db.prepare(o.TOUCH_CONVERSATION_SQL).run({ ...foreign, content: "чужое", setTitle: 1, now }).changes, 0);
    assert.equal(db.prepare(o.TOUCH_TITLE_ON_EDIT_SQL).run({ ...foreign, oldContent: "вопрос", content: "правка", now }).changes, 0);
    // Остановка.
    assert.equal(db.prepare(o.STOP_JOB_SQL).run({ ...foreign, now }).changes, 0);
    assert.equal(db.prepare(o.SAVE_STOPPED_SQL).run({ ...foreign, now, meta: "{}" }).changes, 0);
    assert.equal(db.prepare(o.PROJECT_STOPPED_SQL).run({ ...foreign, now }).changes, 0);
    // Пустой ответ и ошибка.
    assert.equal(db.prepare(o.EMPTY_ANSWER_SQL).run({ ...foreign, now }).changes, 0);
    assert.equal(db.prepare(o.MARK_FAILURE_SQL).run({ ...foreign, now }).changes, 0);
    assert.equal(db.prepare(o.PROJECT_FAILURE_SQL).run({ ...foreign, now, humanError: "ошибка" }).changes, 0);
    assert.equal(db.prepare(o.TRACE_FAILURE_SQL).run({ ...foreign, now, meta: "{}" }).changes, 0);
    assert.equal(db.prepare(o.LINK_TRACE_SQL).run({ ...foreign, now }).changes, 0);
    // Финал.
    assert.equal(db.prepare(o.INSERT_FINAL_SQL).run({ ...foreign, now, meta: "{}" }).changes, 0);
    assert.equal(db.prepare(o.LINK_FINAL_SQL).run({ ...foreign, now }).changes, 0);
    assert.equal(db.prepare(o.ENSURE_DELIVERY_SQL).run({ ...foreign, now, draftId: 1 }).changes, 0);
    assert.equal(db.prepare(o.PROJECT_DONE_SQL).run({ ...foreign, now }).changes, 0);
    // Отмена вопроса.
    assert.equal(db.prepare(o.CANCEL_QUESTION_SQL).run({ ...foreign, now }).changes, 0);
    // Ни одна строка не изменилась.
    const job = db.prepare("SELECT * FROM jobs").get();
    assert.equal(job.status, "running");
    assert.equal(job.answer_text, "частичный");
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 0);
    const conv = db.prepare("SELECT * FROM conversations").get();
    assert.equal(conv.updated_at, 100);
    assert.equal(conv.title, null);
  } finally { db.close(); o.sandbox.cleanup(); }
});

test("чужой диалог (тот же владелец) не затрагивается", async () => {
  const o = await ops();
  const db = new DatabaseSync(":memory:");
  try {
    seedForeign(db);
    db.exec(`INSERT INTO conversations VALUES(3,1,NULL,1,NULL,100);
      INSERT INTO jobs VALUES('other',1,3,'other-turn','running',NULL,1,NULL,NULL,NULL,NULL,NULL,'{}','{}','{}',100,100,0);`);
    const now = 200;
    // Операции по диалогу 3 не задевают диалог 2 и наоборот.
    assert.equal(db.prepare(o.TOUCH_CONVERSATION_SQL).run({ tgId: 1, conversationId: 2, content: "x", setTitle: 1, now }).changes, 1);
    assert.equal(db.prepare("SELECT updated_at FROM conversations WHERE id=3").get().updated_at, 100);
    assert.equal(db.prepare(o.STOP_JOB_SQL).run({ jobId: "own", tgId: 1, conversationId: 3, now }).changes, 0);
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='own'").get().status, "running");
    assert.equal(db.prepare(o.CANCEL_QUESTION_SQL).run({ jobId: "own", tgId: 1, conversationId: 3, now }).changes, 0);
    assert.equal(JSON.parse(db.prepare("SELECT question q FROM jobs WHERE job_id='own'").get().q).state, "asked");
  } finally { db.close(); o.sandbox.cleanup(); }
});

test("устаревшая версия истории не принимает трассу и финал", async () => {
  const o = await ops();
  const db = new DatabaseSync(":memory:");
  try {
    seedForeign(db);
    db.exec("UPDATE conversations SET history_version=5, deleting_at=NULL");
    const now = 200;
    const p = { jobId: "own", tgId: 1, conversationId: 2, now };
    assert.equal(db.prepare(o.TRACE_FAILURE_SQL).run({ ...p, meta: "{}" }).changes, 0);
    assert.equal(db.prepare(o.INSERT_FINAL_SQL).run({ ...p, meta: "{}" }).changes, 0);
    assert.equal(db.prepare(o.SAVE_STOPPED_SQL).run({ ...p, meta: "{}" }).changes, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n, 0);
  } finally { db.close(); o.sandbox.cleanup(); }
});
