import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 6: задание уважает пользовательские настройки инструментов
// (users.tools, null = все включены); payload несёт tools в телефон,
// где filterAllowedTools применяет фильтр.

async function chainSandbox(tools) {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.prepare("INSERT INTO users(id,tg_id,name,tools) VALUES(1,101,'U',?)").run(tools ? JSON.stringify(tools) : null);
  db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version) VALUES(2,1,101,0)").run();
  const { buildQueuedChatTask } = await box.load("lib/agent/chain.js");
  const turn = { turnId: "cturn1", conversationId: 2, tgId: 101, llmCtx: null };
  return { box, db, buildQueuedChatTask, turn };
}

test("chatTask фильтрует инструменты по users.tools", async () => {
  const { box, buildQueuedChatTask, turn } = await chainSandbox({ web_search: false, calculator: false });
  try {
    const task = await buildQueuedChatTask({ turn, conv: { id: 2, tgId: 101 }, history: [] });
    assert.deepEqual(task.tools, ["open_url", "datetime", "file_inspect"]);
  } finally { box.cleanup(); }
});

test("при пустых настройках поле tools отсутствует (всё включено)", async () => {
  const { box, buildQueuedChatTask, turn } = await chainSandbox(null);
  try {
    const task = await buildQueuedChatTask({ turn, conv: { id: 2, tgId: 101 }, history: [] });
    assert.equal("tools" in task, false);
  } finally { box.cleanup(); }
});

test("payload задания несёт tools в телефон", async () => {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  try {
    db.exec("INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1')");
    db.prepare("INSERT INTO users(id,tg_id,name,tools) VALUES(1,101,'U',?)").run(JSON.stringify({ web_search: false }));
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version) VALUES(11,1,101,0)").run();
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
      reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
      VALUES('tj',101,11,'treq','tturn1',1,'preparing',0,0,1048576,16777216,100663296,100663296,
      '{"request":{"text":"вопрос"},"delivery":"miniapp"}','{}',1,1,1)`).run();
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "tj", tgId: 101, conversationId: 11 });
    const payload = JSON.parse(db.prepare("SELECT input_snapshot s FROM jobs WHERE job_id='tj'").get().s).payload;
    assert.deepEqual(payload.tools, ["open_url", "calculator", "datetime", "file_inspect"]);
  } finally { box.cleanup(); }
});
