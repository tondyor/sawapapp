import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 1: очередь ведёт диалог как старый поток — обновляет время активности
// и ставит автоназвание по первому сообщению, не трогая названия пользователя.

async function setup(title) {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.exec("INSERT INTO users(id,tg_id,name) VALUES(1,101,'Владелец')");
  db.prepare("INSERT INTO conversations(id,user_id,tg_id,title,history_version,created_at,updated_at) VALUES(11,1,101,?,1,100,100)").run(title ?? null);
  return { box, db };
}

function seedPreparingJob(db, requestId, snapshot) {
  db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
    reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
    VALUES('job-1',101,11,?,'turn-1',1,'preparing',0,0,1048576,16777216,100663296,100663296,?,NULL,1,1,1)`)
    .run(requestId, JSON.stringify(snapshot));
}

function conversation(db) {
  return db.prepare("SELECT title,updated_at,history_version FROM conversations WHERE id=11").get();
}

test("первое сообщение очереди ставит автоназвание и обновляет активность", async () => {
  const { box, db } = await setup(null);
  try {
    seedPreparingJob(db, "req-title-1", { request: { text: "Как приготовить борщ?" }, delivery: "miniapp" });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "job-1", tgId: 101, conversationId: 11 });
    const conv = conversation(db);
    assert.equal(conv.title, "Как приготовить борщ?");
    assert.ok(Number(conv.updated_at) > 100, "updated_at продвинут");
    // Конвенция колонки — секунды (mode: "timestamp"); миллисекунды сломали бы
    // сортировку шторки и отображение времени.
    assert.ok(Number(conv.updated_at) < 1e10, "updated_at в секундах, не в миллисекундах");
  } finally { box.cleanup(); }
});

test("пользовательское название не перезаписывается, активность обновляется", async () => {
  const { box, db } = await setup("Мой чат");
  try {
    seedPreparingJob(db, "req-title-2", { request: { text: "Другой вопрос" }, delivery: "miniapp" });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "job-1", tgId: 101, conversationId: 11 });
    const conv = conversation(db);
    assert.equal(conv.title, "Мой чат");
    assert.ok(Number(conv.updated_at) > 100);
  } finally { box.cleanup(); }
});

test("заглушка «Новый диалог» заменяется автоназванием", async () => {
  const { box, db } = await setup("Новый диалог");
  try {
    seedPreparingJob(db, "req-title-3", { request: { text: "Про погоду" }, delivery: "miniapp" });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "job-1", tgId: 101, conversationId: 11 });
    assert.equal(conversation(db).title, "Про погоду");
  } finally { box.cleanup(); }
});

test("правка сообщения двигает автоназвание за новым текстом, ручное остаётся", async () => {
  const { box, db } = await setup("старый текст");
  try {
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,created_at) VALUES(7,101,11,'user','старый текст',1)").run();
    seedPreparingJob(db, "req-edit-1", { request: { fromMessageId: 7, editContent: "новый текст" }, delivery: "miniapp" });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "job-1", tgId: 101, conversationId: 11 });
    const conv = conversation(db);
    assert.equal(db.prepare("SELECT content FROM messages WHERE id=7").get().content, "новый текст");
    assert.equal(conv.title, "новый текст");
  } finally { box.cleanup(); }
});

test("сообщение без текста (только вложения) получает название «(вложение)»", async () => {
  const { box, db } = await setup(null);
  try {
    seedPreparingJob(db, "req-attach-1", { request: { text: "", attachments: [{ kind: "image", name: "фото.webp", mime: "image/webp", size: 100 }] }, delivery: "miniapp" });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "job-1", tgId: 101, conversationId: 11 });
    const conv = conversation(db);
    assert.equal(conv.title, "(вложение)", "пустая строка не блокирует автоназвание навсегда");
    assert.ok(Number(conv.updated_at) > 100);
  } finally { box.cleanup(); }
});

test("финальный ответ обновляет активность диалога", async () => {
  const { box, db } = await setup("Диалог");
  try {
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,created_at) VALUES(7,101,11,'user','вопрос',1)").run();
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
      reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,
      input_message_id,answer_text,created_at,updated_at)
      VALUES('job-f',101,11,'req-f','turn-f',1,'result_ready',0,0,1048576,16777216,100663296,100663296,
      '{"request":{},"delivery":"miniapp"}','{}',1,7,'готовый ответ',1,1)`).run();
    const { finalizeJob } = await box.load("lib/jobFinalize.js");
    const r = await finalizeJob({ jobId: "job-f", tgId: 101, conversationId: 11 });
    assert.equal(r.linked, true);
    const conv = conversation(db);
    assert.ok(Number(conv.updated_at) > 100, "активность продвинута финалом");
    assert.equal(conv.title, "Диалог", "финал не меняет название");
  } finally { box.cleanup(); }
});

test("остановка с частичным ответом обновляет активность диалога", async () => {
  const { box, db } = await setup(null);
  try {
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,created_at) VALUES(7,101,11,'user','вопрос',1)").run();
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
      reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,
      input_message_id,answer_text,created_at,updated_at)
      VALUES('job-s',101,11,'req-s','turn-s',1,'running',0,0,1048576,16777216,100663296,100663296,
      '{"request":{},"delivery":"miniapp"}','{}',1,7,'частичный от',1,1)`).run();
    db.prepare("INSERT INTO turns(turn_id,tg_id,conversation_id,status,answer_text,created_at,updated_at) VALUES('turn-s',101,11,'generating','',1,1)").run();
    const { stopJob } = await box.load("lib/jobStop.js");
    const r = await stopJob({ turnId: "turn-s", tgId: 101 });
    assert.equal(r.status, "stopped");
    assert.ok(Number(conversation(db).updated_at) > 100);
  } finally { box.cleanup(); }
});
