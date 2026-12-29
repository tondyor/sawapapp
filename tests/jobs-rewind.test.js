import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("фазы редактирования повторяются после обрыва и не действуют после остановки подготовки", async () => {
  const sandbox=await createSandbox(), db=new DatabaseSync(":memory:");
  try {
    const { EDIT_JOB_INPUT_SQL,DELETE_JOB_TAIL_FILES_SQL,DELETE_JOB_TAIL_SQL,RESET_JOB_HISTORY_SQL } = await sandbox.import("lib/jobPrepare.js");
    const { STOP_JOB_SQL } = await sandbox.import("lib/jobStop.js");
    const { ACTIVATE_PREPARED_SQL } = await sandbox.import("lib/jobPrepare.js");
    db.exec(`CREATE TABLE conversations(id INTEGER,tg_id INTEGER,deleting_at INTEGER,history_version INTEGER,
      summary TEXT,checkpoint TEXT,checkpoint_upto INTEGER,compaction TEXT);
      CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,history_version INTEGER,
        stop_requested INTEGER,question TEXT,updated_at INTEGER,input_message_id INTEGER,input_snapshot TEXT,turn_id TEXT);
      CREATE TABLE messages(id INTEGER,tg_id INTEGER,conversation_id INTEGER,role TEXT,content TEXT);
      CREATE TABLE message_files(message_id INTEGER,tg_id INTEGER,idx INTEGER);
      CREATE TABLE turns(turn_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT);
      INSERT INTO conversations VALUES(2,1,NULL,5,'summary','checkpoint',7,'{"upto":9}');
      INSERT INTO jobs VALUES('j',1,2,'preparing',5,0,NULL,0,NULL,NULL,'t');
      INSERT INTO messages VALUES(7,1,2,'user','old'),(8,1,2,'assistant','tail'),(9,9,2,'assistant','foreign');
      INSERT INTO message_files VALUES(8,1,1),(9,9,1);
      INSERT INTO turns VALUES('t',1,2,'generating');`);
    const p={jobId:'j',tgId:1,conversationId:2,messageId:7};
    const edit=db.prepare(EDIT_JOB_INPUT_SQL), files=db.prepare(DELETE_JOB_TAIL_FILES_SQL),
      tail=db.prepare(DELETE_JOB_TAIL_SQL), reset=db.prepare(RESET_JOB_HISTORY_SQL);
    assert.equal(edit.run({...p,tgId:9,content:'new'}).changes,0);
    assert.equal(edit.run({...p,content:'new'}).changes,1);
    assert.equal(files.run(p).changes,1);
    // Авария после файлов: повтор каждой выполненной фазы безопасен.
    assert.equal(edit.run({...p,content:'new'}).changes,1);
    assert.equal(files.run(p).changes,0);
    assert.equal(tail.run(p).changes,1);
    assert.equal(tail.run(p).changes,0);
    assert.equal(reset.run({...p,isEdit:1}).changes,1);
    assert.equal(reset.run({...p,isEdit:1}).changes,1);
    assert.equal(db.prepare("SELECT content FROM messages WHERE id=7").get().content,'new');
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE tg_id=9").get().n,1);
    const stop=db.prepare(STOP_JOB_SQL);
    assert.equal(stop.run({jobId:'j',tgId:1,conversationId:2,now:100}).changes,1);
    assert.equal(db.prepare("SELECT status FROM jobs").get().status,'preparing');
    assert.equal(db.prepare(ACTIVATE_PREPARED_SQL).run({ ...p,historyVersion:5,snapshot:'{}',now:101 }).changes,1);
    assert.equal(db.prepare("SELECT status FROM jobs").get().status,'stopped');
    assert.equal(edit.run({...p,content:'late'}).changes,0);
    assert.equal(tail.run(p).changes,0);
  } finally {db.close();sandbox.cleanup();}
});
