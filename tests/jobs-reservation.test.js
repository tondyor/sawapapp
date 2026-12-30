import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("SQLite резервирует диалог до записи сообщения и соблюдает квоты", async () => {
  const sandbox = await createSandbox();
  const db = new DatabaseSync(":memory:");
  try {
    const { RESERVE_JOB_SQL } = await sandbox.import("lib/jobReservation.js");
    db.exec(`CREATE TABLE conversations (id INTEGER PRIMARY KEY, tg_id INTEGER NOT NULL, deleting_at INTEGER, history_version INTEGER);
      CREATE TABLE jobs (job_id TEXT PRIMARY KEY, tg_id INTEGER NOT NULL, conversation_id INTEGER NOT NULL,
        request_id TEXT NOT NULL, turn_id TEXT NOT NULL, draft_id INTEGER NOT NULL, status TEXT NOT NULL, stop_requested INTEGER NOT NULL,
        event_seq INTEGER NOT NULL, reserved_bytes INTEGER NOT NULL, final_reserve_bytes INTEGER, owner_byte_limit INTEGER,
        global_byte_limit INTEGER, request_snapshot TEXT, input_snapshot TEXT, history_version INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE UNIQUE INDEX owner_request ON jobs(tg_id, request_id);
      CREATE UNIQUE INDEX active_conversation ON jobs(tg_id, conversation_id)
        WHERE status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing');
      INSERT INTO conversations VALUES (1,10,NULL,0), (2,10,NULL,0), (3,20,NULL,0), (4,10,123,0);`);
    const reserve = db.prepare(RESERVE_JOB_SQL);
    const args = (jobId, tgId, conversationId, requestId, ownerLimit = 1, globalLimit = 2) =>
      ({ jobId, tgId, conversationId, requestId, turnId: jobId, draftId: jobId.length, now: 100, ownerLimit, globalLimit,
        reservedBytes: 50, finalReserveBytes: 10, ownerByteLimit: 1000, globalByteLimit: 1000, snapshot: '{"text":"x"}' });
    assert.equal(reserve.run(args("one", 10, 1, "r1")).changes, 1);
    assert.equal(db.prepare("SELECT request_snapshot FROM jobs WHERE job_id='one'").get().request_snapshot, '{"text":"x"}');
    assert.equal(reserve.run(args("duplicate", 10, 1, "r1")).changes, 0);
    assert.equal(reserve.run(args("busy", 10, 1, "r2", 5)).changes, 0);
    assert.equal(reserve.run(args("owner-quota", 10, 2, "r3")).changes, 0);
    assert.equal(reserve.run(args("other-owner", 20, 1, "r4")).changes, 0);
    assert.equal(reserve.run(args("deleting", 10, 4, "deleted", 5)).changes, 0);
    assert.equal(reserve.run(args("other-user", 20, 3, "r5")).changes, 1);
    assert.equal(reserve.run(args("global-quota", 10, 2, "r6", 5)).changes, 0);
    assert.equal(reserve.run({ ...args("bytes", 10, 2, "bytes", 5, 5), globalByteLimit: 120 }).changes, 0);
    db.prepare("UPDATE jobs SET status='done' WHERE job_id='one'").run();
    assert.equal(reserve.run(args("released", 10, 1, "r7")).changes, 1);
  } finally { db.close(); sandbox.cleanup(); }
});
