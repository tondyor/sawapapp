import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("SQLite сохраняет все id попыток и допускает один захват задания", async () => {
  const sandbox = await createSandbox();
  const db = new DatabaseSync(":memory:");
  try {
    const { RECORD_ATTEMPT_SQL, CLAIM_ATTEMPT_SQL } = await sandbox.import("lib/jobAttempt.js");
    db.exec(`CREATE TABLE jobs(job_id TEXT, tg_id INTEGER, conversation_id INTEGER, status TEXT,
      attempt_id TEXT, event_seq INTEGER, lease_until INTEGER, updated_at INTEGER, input_message_id INTEGER, history_version INTEGER);
      CREATE TABLE job_attempts(attempt_id TEXT PRIMARY KEY, job_id TEXT, tg_id INTEGER,
      conversation_id INTEGER, state TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE conversations(id INTEGER,tg_id INTEGER,deleting_at INTEGER,history_version INTEGER);
      CREATE TABLE messages(id INTEGER,tg_id INTEGER,conversation_id INTEGER,role TEXT);
      CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
      INSERT INTO conversations VALUES(2,1,NULL,4);
      INSERT INTO messages VALUES(7,1,2,'user');
      INSERT INTO settings VALUES('PHONE_CAPACITY_AT','5'),('PHONE_CAPACITY','{"freeSlots":1}');
      INSERT INTO jobs VALUES ('j',1,2,'queued',NULL,0,NULL,0,7,4);`);
    const record = db.prepare(RECORD_ATTEMPT_SQL), claim = db.prepare(CLAIM_ATTEMPT_SQL);
    const p = { jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", now: 10 };
    assert.equal(record.run(p).changes, 1);
    assert.equal(record.run({ ...p, attemptId: "b" }).changes, 1);
    const cap = { leaseUntil: 20, capacityAt: 5, freeSlots: 1, capacityMaxAge: 50 };
    assert.equal(claim.run({ ...p, ...cap }).changes, 1);
    assert.equal(claim.run({ ...p, ...cap, attemptId: "b" }).changes, 0);
    db.exec("INSERT INTO conversations VALUES(3,2,NULL,4); INSERT INTO messages VALUES(8,2,3,'user'); INSERT INTO jobs VALUES('j2',2,3,'queued',NULL,0,NULL,0,8,4)");
    const other = { ...p, jobId: "j2", tgId: 2, conversationId: 3, attemptId: "other" };
    assert.equal(record.run(other).changes, 1);
    assert.equal(claim.run({ ...other, ...cap }).changes, 0);
    db.exec("UPDATE jobs SET status='queued', attempt_id=NULL");
    assert.equal(record.run(p).changes, 0);
    assert.equal(record.run({ ...p, attemptId: "c", tgId: 9 }).changes, 0);
    assert.equal(record.run({ ...p, attemptId: "c" }).changes, 1);
    assert.equal(claim.run({ ...p, ...cap, attemptId: "c" }).changes, 1);
  } finally { db.close(); sandbox.cleanup(); }
});
