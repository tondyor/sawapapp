import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, reset, rowsOf } from "./helpers/tgcloud-sandbox.js";

test("просроченная попытка pull продлевается без смены идентификатора только при действующих проверках", async () => {
  const sandbox = await createSandbox();
  const db = new DatabaseSync(":memory:");
  try {
    const { RENEW_PULL_LEASES_SQL } = await sandbox.import("lib/jobRecovery.js");
    db.exec(`CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,attempt_id TEXT,status TEXT,
      event_seq INTEGER,stop_requested INTEGER,lease_until INTEGER,history_version INTEGER,input_message_id INTEGER);
      CREATE TABLE job_attempts(attempt_id TEXT,job_id TEXT,tg_id INTEGER,conversation_id INTEGER,state TEXT);
      CREATE TABLE conversations(id INTEGER,tg_id INTEGER,deleting_at INTEGER,history_version INTEGER);
      CREATE TABLE messages(id INTEGER,tg_id INTEGER,conversation_id INTEGER,role TEXT);
      CREATE TABLE settings(key TEXT,value TEXT);
      INSERT INTO conversations VALUES(1,42,NULL,7);
      INSERT INTO messages VALUES(10,42,1,'user');
      INSERT INTO jobs VALUES('j',42,1,'a','dispatching',0,0,1,7,10);
      INSERT INTO job_attempts VALUES('a','j',42,1,'reserved');
      INSERT INTO settings VALUES('PHONE_CAPACITY_AT','99999999'),('PHONE_CAPACITY','{"canPull":true,"ready":1}');`);
    const renew = db.prepare(RENEW_PULL_LEASES_SQL);
    const p = { now: 100000000, leaseUntil: 100300000, oldest: 99820000 };
    assert.equal(renew.run(p).changes, 1);
    assert.deepEqual({ ...db.prepare('SELECT attempt_id,status,lease_until FROM jobs').get() },
      { attempt_id: 'a', status: 'dispatching', lease_until: p.leaseUntil });
    db.exec("UPDATE jobs SET lease_until=1; UPDATE conversations SET history_version=8");
    assert.equal(renew.run(p).changes, 0);
    db.exec("UPDATE conversations SET history_version=7; UPDATE messages SET tg_id=99");
    assert.equal(renew.run(p).changes, 0);
    db.exec("UPDATE messages SET tg_id=42; UPDATE jobs SET stop_requested=1");
    assert.equal(renew.run(p).changes, 0);
    db.exec("UPDATE jobs SET stop_requested=0; UPDATE job_attempts SET state='fenced'");
    assert.equal(renew.run(p).changes, 0);
    db.exec("UPDATE job_attempts SET state='reserved'; UPDATE settings SET value='1' WHERE key='PHONE_CAPACITY_AT'");
    assert.equal(renew.run(p).changes, 0);
  } finally { db.close(); sandbox.cleanup(); }
});

test("сверка running не перезаписывает продлённый срок или остановленное задание", async () => {
  const sandbox = await createSandbox();
  try {
    const { recoverAttempts } = await sandbox.import("lib/jobRecovery.js");
    for (const change of [row => { row.leaseUntil = 900000; }, row => { row.status = "stopped"; }]) {
      const state = reset({ jobs: [{ jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", status: "running", eventSeq: 0, leaseUntil: 1 }],
        job_attempts: [{ jobId: "j", tgId: 1, conversationId: 2, attemptId: "a", state: "reserved" }] });
      await recoverAttempts({ now: 100000, reconcile: async () => { change(state.tables.get("jobs")[0]); return "absent"; } });
      assert.equal(rowsOf(state, "jobs")[0].attemptId, "a");
      assert.notEqual(rowsOf(state, "jobs")[0].status, "queued");
      assert.equal(state.tables.get("job_attempts")[0].state, "reserved");
    }
  } finally { sandbox.cleanup(); }
});

test("некорректный dispatching при pull не продлевается и не блокирует running", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ settings: [{ key: "PHONE_CAPACITY", value: '{"canPull":true}' }], jobs: [
      { jobId: "invalid", tgId: 1, conversationId: 2, attemptId: "a", status: "dispatching", eventSeq: 0, leaseUntil: 1 },
      { jobId: "running", tgId: 3, conversationId: 4, attemptId: "b", status: "running", eventSeq: 0, leaseUntil: 2 },
    ] });
    const { recoverAttempts } = await sandbox.import("lib/jobRecovery.js");
    let checked;
    await recoverAttempts({ now: 100000, reconcile: async identity => { checked = identity; return "unknown"; } });
    assert.equal(checked?.jobId, "running");
    assert.equal(rowsOf(state, "jobs").find(j => j.jobId === "invalid").leaseUntil, 1);
    assert.equal(rowsOf(state, "jobs").find(j => j.jobId === "invalid").attemptId, "a");
  } finally { sandbox.cleanup(); }
});
