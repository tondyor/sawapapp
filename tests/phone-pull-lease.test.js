import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { phoneSqlite } from './helpers/phone-sqlite.mjs';
import { REGISTER_MODULE, DurableJobStore, EventJournal, createJobRuntime, controllers } from '../phone/agent.mjs';

const heartbeat = { heartbeat: true, pull: true, capacity: { ready: 1, canPull: true, freeSlots: 1 } };

function seed(db) {
  const now = Date.now(), expired = now - 10 * 60 * 60 * 1000;
  db.prepare('INSERT INTO conversations (id,tg_id,history_version) VALUES (?,?,?)').run(11, 101, 3);
  db.prepare('INSERT INTO messages (id,tg_id,conversation_id,role,content) VALUES (?,?,?,?,?)').run(21, 101, 11, 'user', 'вопрос');
  const snapshot = JSON.stringify({ payload: { kind: 'chat', model: 'test-model', messages: [{ role: 'user', content: 'вопрос' }] } });
  db.prepare(`INSERT INTO jobs (job_id,tg_id,conversation_id,request_id,turn_id,draft_id,input_message_id,history_version,input_snapshot,status,stop_requested,attempt_id,event_seq,lease_until)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('job', 101, 11, 'request', 'turn', 1, 21, 3, snapshot, 'dispatching', 0, 'attempt', 0, expired);
  db.prepare('INSERT INTO job_attempts (attempt_id,job_id,tg_id,conversation_id,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('attempt', 'job', 101, 11, 'reserved', now - 11 * 60 * 60 * 1000, now - 11 * 60 * 60 * 1000);
  return expired;
}

test('просроченная попытка продлевается и повторно не запускается', async () => {
  const box = await phoneSqlite();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-lease-'));
  try {
    const { db } = box;
    const expired = seed(db);
    db.prepare('INSERT INTO conversations (id,tg_id,history_version) VALUES (?,?,?)').run(12, 303, 1);
    db.prepare('INSERT INTO messages (id,tg_id,conversation_id,role,content) VALUES (?,?,?,?,?)').run(22, 202, 12, 'user', 'другая запись');
    db.prepare(`INSERT INTO jobs (job_id,tg_id,conversation_id,request_id,turn_id,draft_id,input_message_id,history_version,input_snapshot,status,stop_requested,attempt_id,event_seq,lease_until)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('foreign', 202, 12, 'foreign-request', 'foreign-turn', 2, 22, 1, '{}', 'dispatching', 0, 'foreign-attempt', 0, expired);
    db.prepare('INSERT INTO job_attempts (attempt_id,job_id,tg_id,conversation_id,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('foreign-attempt', 'foreign', 202, 12, 'reserved', expired - 10000000, expired - 10000000);
    const register = await box.loadInline(REGISTER_MODULE);
    const first = await register(heartbeat);
    assert.equal(first.pullJob?.attemptId, 'attempt');
    assert.deepEqual([first.pullJob.jobId, first.pullJob.tgId, first.pullJob.conversationId], ['job', 101, 11]);
    const renewed = db.prepare('SELECT lease_until FROM jobs WHERE job_id=?').get('job').lease_until;
    assert.ok(renewed > Date.now());
    assert.ok(renewed > expired);
    assert.equal(db.prepare('SELECT lease_until FROM jobs WHERE job_id=?').get('foreign').lease_until, expired);
    const repeated = await register(heartbeat);
    assert.equal(repeated.pullJob?.attemptId, 'attempt');
    let finish, completed;
    const completion = new Promise(resolve => { completed = resolve; });
    const gate = new Promise(resolve => { finish = resolve; });
    let runs = 0;
    const store = new DurableJobStore(path.join(dir, 'jobs'));
    const journal = new EventJournal(path.join(dir, 'events'));
    const runtime = createJobRuntime({ store, journal,
      resources: () => ({ freeBytes: 4e9, totalBytes: 8e9, cpuCount: 4, load1: 0 }),
      run: async task => { runs++; await gate; await task.eventEmitter({ done: true, result: { content: 'ответ' } }); completed(); },
      send: async events => ({ acknowledged: events.map(e => e.eventId), discarded: [] }) });
    assert.equal(runtime.accept(first.pullJob), true);
    assert.equal(runtime.accept(repeated.pullJob), false);
    finish();
    await completion;
    await runtime.flush();
    assert.equal(runs, 1);
    assert.equal(runtime.accept(first.pullJob), false);
    assert.equal(runs, 1);
    db.prepare('UPDATE jobs SET event_seq=1 WHERE job_id=?').run('job');
    assert.equal((await register(heartbeat)).pullJob, null);
    assert.equal(db.prepare('SELECT attempt_id FROM jobs WHERE job_id=?').get('job').attempt_id, 'attempt');
  } finally {
    controllers.clear();
    box.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('не продлеваются отменённые, завершённые и утратившие право на выдачу попытки', async () => {
  const box = await phoneSqlite();
  try {
    const { db } = box;
    const expired = seed(db);
    const register = await box.loadInline(REGISTER_MODULE);
    const cases = [
      ["UPDATE jobs SET status='stopped'", "UPDATE jobs SET status='dispatching'"],
      ['UPDATE jobs SET stop_requested=1', 'UPDATE jobs SET stop_requested=0'],
      ["UPDATE jobs SET status='done'", "UPDATE jobs SET status='dispatching'"],
      ['UPDATE jobs SET event_seq=1', 'UPDATE jobs SET event_seq=0'],
      ["UPDATE jobs SET attempt_id='replacement'", "UPDATE jobs SET attempt_id='attempt'"],
      ["UPDATE job_attempts SET state='fenced'", "UPDATE job_attempts SET state='reserved'"],
      ['UPDATE job_attempts SET tg_id=202', 'UPDATE job_attempts SET tg_id=101'],
      ['UPDATE conversations SET tg_id=202 WHERE id=11', 'UPDATE conversations SET tg_id=101 WHERE id=11'],
      ['UPDATE conversations SET history_version=4 WHERE id=11', 'UPDATE conversations SET history_version=3 WHERE id=11'],
      ['UPDATE conversations SET deleting_at=1 WHERE id=11', 'UPDATE conversations SET deleting_at=NULL WHERE id=11'],
      ['UPDATE messages SET tg_id=202 WHERE id=21', 'UPDATE messages SET tg_id=101 WHERE id=21'],
      ["UPDATE messages SET role='assistant' WHERE id=21", "UPDATE messages SET role='user' WHERE id=21"],
    ];
    for (const [invalidate, restore] of cases) {
      db.exec(invalidate);
      const response = await register(heartbeat);
      assert.equal(response.pullJob, null, invalidate);
      assert.equal(response.pullLarge, null, invalidate);
      assert.equal(db.prepare('SELECT lease_until FROM jobs WHERE job_id=?').get('job').lease_until, expired, invalidate);
      db.exec(restore);
    }
  } finally { box.close(); }
});
