import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("финал сохраняется до done и повтор после сбоя не создаёт дубль", async () => {
  const sandbox = await createSandbox();
  const db = new DatabaseSync(":memory:");
  try {
    const { INSERT_FINAL_SQL, LINK_FINAL_SQL, ENSURE_DELIVERY_SQL, PROJECT_DONE_SQL } = await sandbox.import("lib/jobFinalize.js");
    db.exec(`CREATE TABLE conversations(id INTEGER, tg_id INTEGER, history_version INTEGER, deleting_at INTEGER);
      CREATE TABLE messages(id INTEGER PRIMARY KEY, tg_id INTEGER, conversation_id INTEGER, role TEXT,
        content TEXT, meta TEXT, job_id TEXT, created_at INTEGER);
      CREATE UNIQUE INDEX msg_job_role ON messages(job_id,role);
      CREATE TABLE jobs(job_id TEXT, tg_id INTEGER, conversation_id INTEGER, status TEXT,
        answer_text TEXT, error TEXT, history_version INTEGER, input_message_id INTEGER,
        answer_message_id INTEGER, updated_at INTEGER, request_snapshot TEXT, turn_id TEXT, question TEXT);
      CREATE TABLE turns(turn_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,answer_done INTEGER,
        answer_message_id INTEGER,answer_text TEXT,updated_at INTEGER);
      CREATE TABLE job_deliveries(delivery_id TEXT PRIMARY KEY,job_id TEXT UNIQUE,tg_id INTEGER,
        conversation_id INTEGER,draft_id INTEGER,state TEXT,attempts INTEGER,updated_at INTEGER);
      INSERT INTO conversations VALUES (2,1,4,NULL);
      INSERT INTO messages VALUES(7,1,2,'user','вопрос',NULL,'j',0);
      INSERT INTO jobs VALUES('j',1,2,'result_ready','ответ',NULL,4,7,NULL,0,'{"delivery":"telegram"}','t',NULL);
      INSERT INTO turns VALUES('t',1,2,'generating',0,NULL,'',0);`);
    const insert = db.prepare(INSERT_FINAL_SQL), link = db.prepare(LINK_FINAL_SQL);
    const p = { jobId: "j", tgId: 1, conversationId: 2, now: 100 };
    assert.equal(insert.run({ ...p, meta: null }).changes, 1);
    assert.equal(insert.run({ ...p, meta: null }).changes, 0);
    assert.equal(db.prepare("SELECT status FROM jobs").get().status, "result_ready");
    assert.equal(link.run(p).changes, 0);
    const delivery = db.prepare(ENSURE_DELIVERY_SQL);
    assert.equal(delivery.run({ ...p, draftId: 42 }).changes, 1);
    assert.equal(delivery.run({ ...p, draftId: 42 }).changes, 0);
    assert.equal(link.run(p).changes, 1);
    const job = db.prepare("SELECT * FROM jobs").get();
    assert.equal(job.status, "done");
    assert.ok(job.answer_message_id);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE role='assistant'").get().n, 1);
    assert.equal(db.prepare(PROJECT_DONE_SQL).run(p).changes, 1);
    assert.equal(db.prepare("SELECT status FROM turns").get().status, "done");
    assert.equal(link.run(p).changes, 0);
    db.exec("UPDATE jobs SET status='result_ready', answer_message_id=NULL; UPDATE conversations SET history_version=5");
    assert.equal(link.run(p).changes, 0);
    db.exec("DELETE FROM messages WHERE role='assistant'");
    assert.equal(insert.run({ ...p, meta: null }).changes, 0);
    db.exec("UPDATE conversations SET history_version=4, deleting_at=1");
    assert.equal(insert.run({ ...p, meta: null }).changes, 0);
    db.exec("UPDATE conversations SET deleting_at=NULL");
    assert.equal(insert.run({ ...p, tgId: 9, meta: null }).changes, 0);
  } finally { db.close(); sandbox.cleanup(); }
});
