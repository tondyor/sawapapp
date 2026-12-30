import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 1: при отказе очереди (квоты исчерпаны) созданный для запроса диалог
// не остаётся пустым в списке — удаляется вместе с заявкой; существующий
// диалог пользователя и ожидающая заявка (waitingCapacity) не затрагиваются.

function busyJob(db, conv, i) {
  db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
    reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
    VALUES(?,?,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`)
    .run(`busy-${i}`, 101, conv, `busy-req-${i}`, `busy-turn-${i}`);
}

async function setupWithFullQueue() {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.exec("INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1')");
  db.prepare("INSERT INTO users(id,tg_id,name) VALUES(1,101,'Владелец')").run();
  for (const id of [11, 12])
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,1,101,0,1,1)").run(id);
  busyJob(db, 11, 1);
  busyJob(db, 12, 2);
  return { box, db };
}

test("отказ очереди не оставляет пустой новый диалог (резерв переполнен байтами)", async () => {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  try {
    db.exec("INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1')");
    db.prepare("INSERT INTO users(id,tg_id,name) VALUES(1,101,'Владелец')").run();
    // Активная квота владельца заполнена, а waiting-резерв — по байтам: 2 заявки по 64 МБ.
    for (let i = 0; i < 2; i++) {
      db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,1,101,0,1,1)").run(30 + i);
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,101,?,?,?,1,'preparing',0,0,67108864,16777216,100663296,536870912,'{"request":{}}','{"waitingCapacity":true}',1,1,1)`)
        .run(`wb-${i}`, 30 + i, `wb-req-${i}`, `wb-turn-${i}`);
      db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,1,101,0,1,1)").run(40 + i);
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,101,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`)
        .run(`bq-${i}`, 40 + i, `bq-req-${i}`, `bq-turn-${i}`);
    }
    const start = (await box.load("endpoints/startTurn.js")).default;
    await assert.rejects(
      start({ text: "вопрос", requestId: "rq-1" }, { initData: { user: { id: 101 } } }),
      /Очередь сейчас заполнена/,
    );
    assert.equal(db.prepare("SELECT count(*) n FROM conversations WHERE tg_id=101").get().n, 4, "созданный под отказ диалог удалён");
    const list = await (await box.load("endpoints/listConversations.js")).default({}, { initData: { user: { id: 101 } } });
    assert.equal(list.conversations.length, 4);
  } finally { box.cleanup(); }
});

test("при отказе для существующего диалога сам диалог не удаляется", async () => {
  const { box, db } = await setupWithFullQueue();
  try {
    const start = (await box.load("endpoints/startTurn.js")).default;
    await assert.rejects(
      start({ text: "вопрос", conversationId: 11, requestId: "rq-2" }, { initData: { user: { id: 101 } } }),
      e => e.code === "CONVERSATION_BUSY",
    );
    assert.equal(db.prepare("SELECT count(*) n FROM conversations WHERE id=11").get().n, 1);
  } finally { box.cleanup(); }
});

test("ожидающая заявка (waitingCapacity) спасает диалог от удаления", async () => {
  const { box, db } = await setupWithFullQueue();
  try {
    const start = (await box.load("endpoints/startTurn.js")).default;
    const res = await start({ text: "вопрос", requestId: "rq-3" }, { initData: { user: { id: 101 } } });
    assert.equal(res.jobStatus, "preparing");
    assert.ok(res.userMessageId);
    assert.equal(db.prepare("SELECT count(*) n FROM messages").get().n, 1);
    assert.ok(db.prepare("SELECT id FROM conversations WHERE tg_id=101").all().length >= 3, "диалог с сообщением остался");
  } finally { box.cleanup(); }
});

test("если даже waiting-резерв отказал — новый пустой диалог удаляется и ошибка честная", async () => {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  try {
    db.exec("INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1')");
    db.prepare("INSERT INTO users(id,tg_id,name) VALUES(1,101,'Владелец')").run();
    // Активная квота владельца заполнена и лимит резерва исчерпан: 4 waiting уже стоят.
    for (let i = 0; i < 4; i++) {
      db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,1,101,0,1,1)").run(20 + i);
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,101,?,?,?,1,'preparing',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{"waitingCapacity":true}',1,1,1)`)
        .run(`wt-${i}`, 20 + i, `wt-req-${i}`, `wt-turn-${i}`);
    }
    for (let i = 0; i < 2; i++) {
      db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,1,101,0,1,1)").run(40 + i);
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,101,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`)
        .run(`bq-${i}`, 40 + i, `bq-req-${i}`, `bq-turn-${i}`);
    }
    const start = (await box.load("endpoints/startTurn.js")).default;
    await assert.rejects(
      start({ text: "вопрос", requestId: "rq-4" }, { initData: { user: { id: 101 } } }),
      /Очередь сейчас заполнена|Не удалось сохранить сообщение/,
    );
    assert.equal(db.prepare("SELECT count(*) n FROM conversations").get().n, 6, "пустой диалог под отказ удалён");
  } finally { box.cleanup(); }
});
