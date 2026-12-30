import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 1: при заполненной очереди заявка хранится в ограниченном резерве
// (waitingCapacity), сообщение пользователя сохраняется сразу, а продвижение
// происходит при освобождении квоты. Пустых чатов не остаётся.

function seedUserAndConversations(db, tgId, convIds) {
  db.prepare("INSERT INTO users(id,tg_id,name) VALUES(100,?,'Владелец')").run(tgId);
  for (const id of convIds)
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(?,?,?,0,1,1)").run(id, 100, tgId);
}

async function setup() {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  db.exec("INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1')");
  return { box, db };
}

test("при заполненной очереди заявка сохраняется в резерве и сообщение пользователя не теряется", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11, 12, 13]);
    // Квота владельца заполнена: два активных задания (capacity по умолчанию 1 → ownerLimit 2).
    for (const conv of [11, 12])
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,?,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`).run(`job-${conv}`, 101, conv, `busy-${conv}`, `turn-${conv}`);
    const start = (await box.load("endpoints/startTurn.js")).default;
    const res = await start({ text: "вопрос при полной очереди", requestId: "wait-1" }, { initData: { user: { id: 101 } } });
    assert.equal(res.status, "generating");
    assert.equal(res.jobStatus, "preparing");
    assert.ok(res.userMessageId, "сообщение пользователя сохранено сразу");
    const job = db.prepare("SELECT * FROM jobs WHERE request_id='wait-1'").get();
    assert.equal(job.status, "preparing");
    assert.equal(db.prepare(`SELECT json_extract(input_snapshot,'$.waitingCapacity') w FROM jobs WHERE request_id='wait-1'`).get().w, 1);
    const msg = db.prepare("SELECT content,conversation_id,role FROM messages WHERE id=?").get(res.userMessageId);
    assert.equal(msg.role, "user");
    assert.equal(msg.content, "вопрос при полной очереди");
    assert.equal(msg.conversation_id, job.conversation_id);
    // Диалог не пустой и виден в списке.
    const list = await (await box.load("endpoints/listConversations.js")).default({}, { initData: { user: { id: 101 } } });
    assert.ok(list.conversations.some(c => c.id === job.conversation_id));
  } finally { box.cleanup(); }
});

test("повтор того же requestId возвращает ту же заявку без дублей", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11, 12]);
    for (const conv of [11, 12])
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,?,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`).run(`job-${conv}`, 101, conv, `busy-${conv}`, `turn-${conv}`);
    const start = (await box.load("endpoints/startTurn.js")).default;
    const input = { text: "вопрос", requestId: "wait-2" };
    const first = await start(input, { initData: { user: { id: 101 } } });
    const second = await start(input, { initData: { user: { id: 101 } } });
    assert.equal(second.turnId, first.turnId);
    assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE request_id='wait-2'").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=?").get(first.conversationId).n, 1);
  } finally { box.cleanup(); }
});

test("освободившаяся квота продвигает заявку: promote держит preparing, повторный resume активирует", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11, 12, 13]);
    for (const conv of [11, 12])
      db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,request_id,turn_id,draft_id,status,stop_requested,event_seq,
        reserved_bytes,final_reserve_bytes,owner_byte_limit,global_byte_limit,request_snapshot,input_snapshot,history_version,created_at,updated_at)
        VALUES(?,?,?,?,?,1,'queued',0,0,1048576,16777216,100663296,100663296,'{"request":{}}','{}',1,1,1)`).run(`job-${conv}`, 101, conv, `busy-${conv}`, `turn-${conv}`);
    const start = (await box.load("endpoints/startTurn.js")).default;
    const res = await start({ text: "вопрос", requestId: "wait-3" }, { initData: { user: { id: 101 } } });
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    const { promoteWaitingJob } = await box.load("lib/jobReservation.js");
    const identity = { jobId: res.jobId ?? null, tgId: 101, conversationId: res.conversationId };
    // Квота ещё занята — promote не проходит.
    assert.equal((await promoteWaitingJob({ ...identity, capacity: 1 })).rowsAffected ?? 0, 0);
    // Освобождаем очередь.
    db.prepare("UPDATE jobs SET status='done' WHERE request_id LIKE 'busy-%'").run();
    const waiting = db.prepare("SELECT job_id,tg_id,conversation_id,input_message_id FROM jobs WHERE request_id='wait-3'").get();
    const promoted = await promoteWaitingJob({ jobId: waiting.job_id, tgId: waiting.tg_id,
      conversationId: waiting.conversation_id, capacity: 2 });
    assert.equal(Number(promoted?.rowsAffected), 1);
    const afterPromote = db.prepare("SELECT status,input_snapshot FROM jobs WHERE job_id=?").get(waiting.job_id);
    assert.equal(afterPromote.status, "preparing");
    assert.notEqual(JSON.parse(afterPromote.input_snapshot ?? "{}").waitingCapacity, 1);
    const activated = await resumePreparingJob({ jobId: waiting.job_id, tgId: 101, conversationId: waiting.conversation_id });
    assert.equal(activated.activated, true);
    const job = db.prepare("SELECT * FROM jobs WHERE job_id=?").get(waiting.job_id);
    assert.equal(job.status, "queued");
    assert.ok(JSON.parse(job.input_snapshot).payload, "полезная нагрузка собрана");
    assert.ok(job.attempt_id === null || job.attempt_id === undefined);
  } finally { box.cleanup(); }
});

test("jobRecover доводит запись входа и продвигает одну ожидающую заявку", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11, 12]);
    const { reserveWaitingJob } = await box.load("lib/jobReservation.js");
    const waiting = [];
    for (const [i, conv] of [11, 12].entries()) {
      const row = await reserveWaitingJob({
        jobId: `wjob-${i}`, tgId: 101, conversationId: conv, requestId: `wreq-${i}`, turnId: `wturn-${i}`,
        inputBytes: 4096, finalReserveBytes: 16 * 1024 * 1024, ownerByteLimit: 96 * 1024 * 1024,
        globalByteLimit: 96 * 1024 * 1024, inputSnapshot: { request: { text: `вопрос ${i}` }, delivery: "miniapp" },
      });
      assert.ok(row, "резерв принят");
      waiting.push(row);
    }
    const recover = (await box.load("tasks/jobRecover.js")).default;
    await recover();
    const statuses = db.prepare("SELECT job_id,status,input_message_id FROM jobs ORDER BY job_id").all();
    const promoted = statuses.filter(j => j.status === "queued");
    assert.equal(promoted.length, 1, "продвинута ровно одна заявка");
    for (const j of statuses)
      assert.ok(j.input_message_id, "вход всех ожидающих записан");
  } finally { box.cleanup(); }
});

test("резерв ограничен: больше четырёх ожидающих заявок владельца не принимается", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11, 12, 13, 14, 15, 16]);
    const { reserveWaitingJob } = await box.load("lib/jobReservation.js");
    const args = i => ({
      jobId: `wjob-${i}`, tgId: 101, conversationId: 11 + i, requestId: `wreq-${i}`, turnId: `wturn-${i}`,
      inputBytes: 4096, finalReserveBytes: 16 * 1024 * 1024, ownerByteLimit: 96 * 1024 * 1024,
      globalByteLimit: 96 * 1024 * 1024, inputSnapshot: { request: { text: `вопрос ${i}` }, delivery: "miniapp" },
    });
    for (let i = 0; i < 4; i++) assert.ok(await reserveWaitingJob(args(i)), `заявка ${i} принята`);
    assert.equal(await reserveWaitingJob(args(4)), null, "пятая заявка владельца отклонена");
    // Чужой владелец имеет собственный лимит, глобальный (32) не исчерпан.
    db.prepare("INSERT INTO users(id,tg_id,name) VALUES(101,202,'Другой')").run();
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,history_version,created_at,updated_at) VALUES(50,101,202,0,1,1)").run();
    const foreign = await reserveWaitingJob({ ...args(9), tgId: 202, conversationId: 50, jobId: "wjob-9", requestId: "wreq-9", turnId: "wturn-9" });
    assert.ok(foreign, "чужой владелец не блокирован лимитом первого");
  } finally { box.cleanup(); }
});

test("остановка ожидающей заявки помечает её stopped, сообщение остаётся", async () => {
  const { box, db } = await setup();
  try {
    seedUserAndConversations(db, 101, [11]);
    const { reserveWaitingJob } = await box.load("lib/jobReservation.js");
    const row = await reserveWaitingJob({
      jobId: "wjob-s", tgId: 101, conversationId: 11, requestId: "wreq-s", turnId: "wturn-s",
      inputBytes: 4096, finalReserveBytes: 16 * 1024 * 1024, ownerByteLimit: 96 * 1024 * 1024,
      globalByteLimit: 96 * 1024 * 1024, inputSnapshot: { request: { text: "вопрос" }, delivery: "miniapp" },
    });
    assert.ok(row);
    const { resumePreparingJob } = await box.load("lib/jobPrepare.js");
    await resumePreparingJob({ jobId: "wjob-s", tgId: 101, conversationId: 11 });
    const { stopJob } = await box.load("lib/jobStop.js");
    const stopped = await stopJob({ turnId: "wturn-s", tgId: 101 });
    assert.equal(stopped.status, "stopped");
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='wjob-s'").get().status, "stopped");
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=11").get().n, 1, "сообщение пользователя сохранено");
  } finally { box.cleanup(); }
});
