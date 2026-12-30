import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("остановка принадлежит владельцу и сохраняет частичный ответ единожды", async () => {
  const sandbox = await createSandbox(), db = new DatabaseSync(":memory:");
  try {
    const { STOP_JOB_SQL, SAVE_STOPPED_SQL, PROJECT_STOPPED_SQL } = await sandbox.import("lib/jobStop.js");
    db.exec(`CREATE TABLE conversations(id INTEGER,tg_id INTEGER,history_version INTEGER,deleting_at INTEGER);
      CREATE TABLE messages(id INTEGER PRIMARY KEY,tg_id INTEGER,conversation_id INTEGER,role TEXT,content TEXT,meta TEXT,job_id TEXT,created_at INTEGER);
      CREATE UNIQUE INDEX message_job_role ON messages(job_id,role);
      CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,answer_text TEXT,
        history_version INTEGER,input_message_id INTEGER,turn_id TEXT,updated_at INTEGER,question TEXT,stop_requested INTEGER,input_snapshot TEXT);
      CREATE TABLE turns(turn_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,answer_text TEXT,answer_message_id INTEGER,updated_at INTEGER);
      INSERT INTO conversations VALUES(2,1,4,NULL); INSERT INTO messages VALUES(7,1,2,'user','вопрос',NULL,'j',0);
      INSERT INTO jobs VALUES('j',1,2,'running','часть',4,7,'t',0,NULL,0,NULL);
      INSERT INTO turns VALUES('t',1,2,'generating','',NULL,0);`);
    const p = { jobId:"j",tgId:1,conversationId:2,now:1 };
    assert.equal(db.prepare(STOP_JOB_SQL).run({ ...p,tgId:9 }).changes,0);
    assert.equal(db.prepare(STOP_JOB_SQL).run(p).changes,1);
    assert.equal(db.prepare(SAVE_STOPPED_SQL).run(p).changes,1);
    assert.equal(db.prepare(SAVE_STOPPED_SQL).run(p).changes,0);
    assert.equal(db.prepare(PROJECT_STOPPED_SQL).run(p).changes,1);
    assert.equal(db.prepare("SELECT status FROM turns").get().status,"stopped");
    assert.equal(db.prepare("SELECT count(*) AS n FROM messages WHERE role='assistant'").get().n,1);
  } finally { db.close(); sandbox.cleanup(); }
});
