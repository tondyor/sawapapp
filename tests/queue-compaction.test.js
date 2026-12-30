import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 7: очередь запускает автосжатие длинной истории при подготовке
// задания (порог 600k токенов по несжатой части); недоступный телефон
// подготовке задания не мешает; ручное сжатие не конфликтует.

async function preparingSandbox() {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.prepare("INSERT INTO users(id,tg_id,name) VALUES(1,101,'U')").run();
  db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,checkpoint_upto) VALUES(11,1,101,0,NULL)").run();
  return { box, db };
}

function seedJob(db) {
  db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
    reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
    VALUES('cj',101,11,'creq','cturn1',1,'preparing',0,0,1048576,16777216,100663296,100663296,
    '{"request":{"text":"вопрос"},"delivery":"miniapp"}','{}',1,1,1)`).run();
}

test("длинная история запускает автосжатие при подготовке задания", async () => {
  const { box, db } = await preparingSandbox();
  try {
    // ~800k токенов несжатой истории (6 сообщений по ~530k символов).
    db.prepare("INSERT INTO settings(key,value) VALUES('PHONE_RELAY_URL','https://test-relay-abc.trycloudflare.com')").run();
    for (let i = 0; i < 6; i++)
      db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,created_at) VALUES(?,?,11,?,'x',1)")
        .run(10 + i, 101, i % 2 ? "assistant" : "user");
    const big = "ф".repeat(530000);
    for (let i = 0; i < 6; i++)
      db.prepare("UPDATE messages SET content=? WHERE id=?").run(big, 10 + i);
    seedJob(db);
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    const r = await resumePreparingJob({ jobId: "cj", tgId: 101, conversationId: 11 });
    assert.equal(r.activated, true, "задание активируется несмотря на сжатие");
    const state = globalThis.__SAWAP_SERVER_TEST__;
    const taskCalls = (state?.fetchCalls ?? []).filter(c => c.url.endsWith("/task"));
    assert.ok(taskCalls.length >= 1, "checkpoint-задание ушло на телефон");
    // Повторный вызов на активном задании ничего не ломает.
    await resumePreparingJob({ jobId: "cj", tgId: 101, conversationId: 11 });
  } finally { box.cleanup(); }
});

test("короткая история не запускает сжатие; телефон недоступен — подготовка идёт", async () => {
  const { box, db } = await preparingSandbox();
  try {
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,created_at) VALUES(10,101,11,'user','короткий',1)").run();
    seedJob(db);
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    // Состояние шима переживает тесты — считаем только вызовы этого прогона.
    const state = globalThis.__SAWAP_SERVER_TEST__;
    const before = (state?.fetchCalls ?? []).length;
    const r = await resumePreparingJob({ jobId: "cj", tgId: 101, conversationId: 11 });
    assert.equal(r.activated, true);
    const taskCalls = (state?.fetchCalls ?? []).slice(before).filter(c => c.url.endsWith("/task"));
    assert.equal(taskCalls.length, 0, "порог не достигнут — вызовов нет");
    // Недоступный телефон (нет PHONE_RELAY_URL): повтор с длинной историей
    // всё равно активирует задание.
    db.prepare("UPDATE jobs SET status='done' WHERE job_id='cj'").run();
    const big = "ф".repeat(530000);
    db.prepare("UPDATE messages SET content=? WHERE id=10").run(big);
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
      reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
      VALUES('cj2',101,11,'creq2','cturn2',1,'preparing',0,0,1048576,16777216,100663296,100663296,
      '{"request":{"text":"вопрос"},"delivery":"miniapp"}','{}',1,1,1)`).run();
    const r2 = await resumePreparingJob({ jobId: "cj2", tgId: 101, conversationId: 11 });
    assert.equal(r2.activated, true, "сбой сжатия не мешает заданию");
  } finally { box.cleanup(); }
});
