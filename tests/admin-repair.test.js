import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";

// Этап 8: одноразовое восстановление существующих данных — автоназвания,
// время активности и метаданные финальных сообщений из результатов заданий.
// Только UPDATE существующих записей; только подтверждённые связи
// владелец+диалог+задание+сообщение; пользовательские названия не трогаем.

const MS = 1_700_000_000_000;

async function repairSandbox() {
  const box = await createDispatchSqliteSandbox();
  const db = box.db;
  const ctx = { initData: { user: { id: 1707415385 } } };
  const foreignCtx = { initData: { user: { id: 42 } } };
  const { default: adminRepairChats } = await box.load("endpoints/adminRepairChats.js");
  return { box, db, ctx, foreignCtx, adminRepairChats };
}

test("административное восстановление заполняет названия, активность и метаданные", async () => {
  const { box, db, ctx, adminRepairChats } = await repairSandbox();
  try {
    // A: без названия — из первого сообщения.
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,title,history_version,deleting_at,created_at,updated_at) VALUES(11,1,101,NULL,0,NULL,1,1)").run();
    // B: ручное название — не трогается.
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,title,history_version,deleting_at,created_at,updated_at) VALUES(12,1,101,'Мой чат',0,NULL,1,1)").run();
    // C: заглушка — заменяется.
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,title,history_version,deleting_at,created_at,updated_at) VALUES(13,1,101,'Новый диалог',0,NULL,1,1)").run();
    // D: активность отстаёт от сообщений.
    db.prepare("INSERT INTO conversations(id,user_id,tg_id,title,history_version,deleting_at,created_at,updated_at) VALUES(14,1,101,'Хронология',0,NULL,1,1)").run();
    for (const [conv, first] of [[11, "Как приготовить борщ?"], [12, "Ручной вопрос"], [13, "Про погоду"], [14, "Про время"]])
      db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,job_id,created_at) VALUES(?,101,?,'user',?,NULL,?)")
        .run(conv, conv, first, MS);
    // Финальный ответ без метаданных + задание с payload и usage.
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,meta,job_id,created_at) VALUES(20,101,11,'assistant','готовый ответ',NULL,'j11',?)").run(MS + 5000);
    db.prepare(`INSERT INTO jobs(job_id,tg_id,conversation_id,turn_id,status,error,history_version,input_message_id,answer_text,answer_message_id,
      request_snapshot,input_snapshot,result,created_at,updated_at)
      VALUES('j11',101,11,'t11','done',NULL,1,11,'готовый ответ',20,
      '{"request":{},"delivery":"miniapp"}','{"payload":{"model":"m1","opts":{"reasoningEffort":"high"}}}',
      '{"content":"готовый ответ","thinking":"размышлял вслух","usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',?,?)`)
      .run(MS, MS + 5000);
    // Сообщение без связи с заданием — не трогается.
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,meta,job_id,created_at) VALUES(21,101,11,'assistant','старый след',NULL,NULL,?)").run(MS + 6000);
    // Сообщение с несуществующим заданием — не трогается (связь не подтверждена).
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content,meta,job_id,created_at) VALUES(22,202,11,'assistant','чужое',NULL,'jghost',?)").run(MS + 7000);

    const r = await adminRepairChats({}, ctx);
    assert.ok(r.titles >= 2, "названия заполнены");
    assert.ok(r.activity >= 1, "активность восстановлена");
    assert.ok(r.meta >= 1, "метаданные восстановлены");

    const title = c => db.prepare("SELECT title,updated_at FROM conversations WHERE id=?").get(c).title;
    assert.equal(title(11), "Как приготовить борщ?");
    assert.equal(title(12), "Мой чат", "ручное название сохранено");
    assert.equal(title(13), "Про погоду", "заглушка заменена");
    const updated = c => db.prepare("SELECT updated_at FROM conversations WHERE id=?").get(c).updated_at;
    assert.equal(updated(14), Math.floor(MS / 1000), "активность по сообщениям");
    const meta = JSON.parse(db.prepare("SELECT meta m FROM messages WHERE id=20").get().m);
    assert.equal(meta.model, "m1");
    assert.equal(meta.reasoningEffort, "high");
    assert.deepEqual(meta.tokens, { prompt: 10, completion: 3, total: 13 });
    assert.equal(meta.thinking, "размышлял вслух");
    assert.equal(db.prepare("SELECT meta m FROM messages WHERE id=21").get().m, null, "без связи с заданием метаданные не выдумываются");
    assert.equal(db.prepare("SELECT meta m FROM messages WHERE id=22").get().m, null, "несуществующее задание не трогается");
    // Идемпотентность: повторный вызов ничего не меняет.
    const again = await adminRepairChats({}, ctx);
    assert.deepEqual(again, { titles: 0, activity: 0, meta: 0 });
  } finally { box.cleanup(); }
});

test("не администратор получает запрет", async () => {
  const { box, foreignCtx, adminRepairChats } = await repairSandbox();
  try {
    await assert.rejects(adminRepairChats({}, foreignCtx), e => e.code === "FORBIDDEN");
  } finally { box.cleanup(); }
});
