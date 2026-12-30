import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("подготовленное задание становится queued только после проекции и проверки версии", async () => {
  const sandbox = await createSandbox(), db = new DatabaseSync(":memory:");
  try {
    const { PROJECT_PREPARED_SQL, ACTIVATE_PREPARED_SQL } = await sandbox.import("lib/jobPrepare.js");
    db.exec(`CREATE TABLE conversations(id INTEGER,tg_id INTEGER,history_version INTEGER,deleting_at INTEGER);
      CREATE TABLE messages(id INTEGER,tg_id INTEGER,conversation_id INTEGER,role TEXT);
      CREATE TABLE turns(turn_id TEXT PRIMARY KEY,tg_id INTEGER,conversation_id INTEGER,status TEXT,
        question TEXT,answer_text TEXT,answer_done INTEGER,created_at INTEGER,updated_at INTEGER);
      CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,turn_id TEXT,status TEXT,
        input_message_id INTEGER,history_version INTEGER,input_snapshot TEXT,updated_at INTEGER,stop_requested INTEGER);
      INSERT INTO conversations VALUES(2,1,4,NULL); INSERT INTO messages VALUES(7,1,2,'user');
      INSERT INTO jobs VALUES('j',1,2,'t','preparing',NULL,NULL,NULL,0,0);`);
    const project = db.prepare(PROJECT_PREPARED_SQL), activate = db.prepare(ACTIVATE_PREPARED_SQL);
    const p = { jobId:"j",tgId:1,conversationId:2,messageId:7,historyVersion:4,now:1 };
    assert.equal(activate.run({ ...p, snapshot:"{}" }).changes, 0);
    assert.equal(project.run({ ...p, question:"текст" }).changes, 1);
    assert.equal(project.run({ ...p, question:"текст" }).changes, 0);
    assert.equal(activate.run({ ...p, snapshot:"{}" }).changes, 1);
    assert.equal(db.prepare("SELECT status FROM jobs").get().status,"queued");
    db.exec("UPDATE jobs SET status='preparing'; UPDATE conversations SET history_version=5");
    assert.equal(activate.run({ ...p, snapshot:"{}" }).changes, 0);
    assert.equal(project.run({ ...p, tgId:9, question:"x" }).changes, 0);
  } finally { db.close(); sandbox.cleanup(); }
});

test("пересчёт байтов атомарно учитывает владельца и глобальную очередь", async () => {
  const sandbox = await createSandbox(), db = new DatabaseSync(":memory:");
  try {
    const { RESIZE_JOB_SQL } = await sandbox.import("lib/jobPrepare.js");
    db.exec(`CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,reserved_bytes INTEGER,
      updated_at INTEGER,owner_byte_limit INTEGER,global_byte_limit INTEGER,input_snapshot TEXT);
      INSERT INTO jobs VALUES('a',1,1,'preparing',20,0,100,100,NULL),('b',2,2,'queued',50,0,100,100,NULL);`);
    const q=db.prepare(RESIZE_JOB_SQL), p={jobId:'a',tgId:1,conversationId:1,now:1};
    assert.equal(q.run({...p,requiredBytes:51}).changes,0);
    assert.equal(q.run({...p,requiredBytes:50}).changes,1);
    assert.equal(db.prepare("SELECT reserved_bytes FROM jobs WHERE job_id='a'").get().reserved_bytes,50);
    assert.equal(q.run({...p,tgId:9,requiredBytes:10}).changes,0);
  } finally { db.close(); sandbox.cleanup(); }
});
