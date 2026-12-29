import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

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
