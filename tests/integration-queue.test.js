import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDispatchSqliteSandbox } from './helpers/dispatch-sqlite-sandbox.mjs';
import { DurableJobStore, EventJournal, createJobRuntime, runTask, controllers } from '../phone/agent.mjs';

test('очередь от startTurn до результата через SQLite и телефон', {timeout:15000}, async () => {
 const box=await createDispatchSqliteSandbox(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'full-job-')), oldFetch=globalThis.fetch;
 try {
  const db=box.db, now=Date.now();
  db.exec("INSERT INTO users(id,tg_id) VALUES(1,101),(2,202); INSERT INTO conversations(id,user_id,tg_id,history_version) VALUES(11,1,101,0),(22,2,202,0); INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1'),('PHONE_TUNNEL_OK','1')");
  db.prepare("INSERT INTO settings(key,value) VALUES('PHONE_CAPACITY',?),('PHONE_CAPACITY_AT',?)").run(JSON.stringify({freeSlots:2}),String(now));
  const start=(await box.load('endpoints/startTurn.js')).default, sweep=(await box.load('endpoints/sweepTurns.js')).default;
  const ctx=id=>({initData:{user:{id}}});
  const input={text:'первый вопрос',conversationId:11,requestId:'request-1'};
  const one=await start(input,ctx(101));
  assert.equal(one.jobStatus,'queued'); assert.ok(one.userMessageId);
  const duplicate=await start(input,ctx(101)); assert.equal(duplicate.turnId,one.turnId);
  await assert.rejects(start({...input,text:'изменённый вопрос'},ctx(101)),e=>e.code==='REQUEST_CONFLICT');
  await assert.rejects(start({...input,requestId:'request-2'},ctx(101)),e=>e.code==='CONVERSATION_BUSY');
  await assert.rejects(start({...input,requestId:'foreign'},ctx(202)),e=>e.code==='CONV_NOT_FOUND');
  const two=await start({text:'второй вопрос',conversationId:22,requestId:'request-1'},ctx(202));
  assert.equal(two.jobStatus,'queued'); assert.notEqual(two.turnId,one.turnId);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE role=\'user\'').get().n,2);
  let complete;const done=new Promise(resolve=>{complete=resolve;});
  globalThis.fetch=async url=>{assert.match(String(url),/\/chat\/completions$/);return new Response('data: {"choices":[{"delta":{"content":"ответ"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});};
  const ingest=(await box.load('lib/jobIngestStandalone.js')).default;
  const runtime=createJobRuntime({store:new DurableJobStore(path.join(dir,'jobs')),journal:new EventJournal(path.join(dir,'events')),resources:()=>({freeBytes:4e9,totalBytes:8e9,cpuCount:4,load1:0}),run:async(task,ac)=>{try{await runTask(task,ac);}finally{complete();}},send:events=>ingest({events})});
  const {dispatchJob}=await box.load('lib/jobDispatch.js');
  assert.equal((await dispatchJob({send:async cmd=>{assert.equal(runtime.accept(cmd),true);return {ok:true};}})).dispatched,true);
  await done; await runtime.flush();
  const ready=db.prepare("SELECT * FROM jobs WHERE status='result_ready'").get(); assert.ok(ready);
  const {finalizeJob,INSERT_FINAL_SQL}=await box.load('lib/jobFinalize.js');
  // Имитация остановки после вставки ответа и до связывания задания.
  db.prepare(INSERT_FINAL_SQL).run({jobId:ready.job_id,tgId:ready.tg_id,conversationId:ready.conversation_id,now:Date.now(),meta:null});
  assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id=?").get(ready.job_id).status,'result_ready');
  assert.equal((await finalizeJob({jobId:ready.job_id,tgId:ready.tg_id,conversationId:ready.conversation_id})).linked,true);
  await finalizeJob({jobId:ready.job_id,tgId:ready.tg_id,conversationId:ready.conversation_id});
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE job_id=? AND role='assistant'").get(ready.job_id).n,1);
  const result=await sweep({},ctx(ready.tg_id));
  assert.ok(JSON.stringify(result).includes('ответ')); assert.ok(JSON.stringify(result).includes('done'));
  assert.equal(db.prepare('SELECT count(*) n FROM job_deliveries').get().n,0);
 } finally {globalThis.fetch=oldFetch;controllers.clear();box.cleanup();fs.rmSync(dir,{recursive:true,force:true});}
});

test('неизвестный отказ телефона и восстановление записи после обрыва', {timeout:15000}, async () => {
 const box=await createDispatchSqliteSandbox();
 try {
  const db=box.db, now=Date.now();
  db.exec("INSERT INTO users(id,tg_id) VALUES(1,101); INSERT INTO conversations(id,user_id,tg_id,history_version) VALUES(11,1,101,0); INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1'),('PHONE_TUNNEL_OK','1')");
  db.prepare("INSERT INTO settings(key,value) VALUES('PHONE_CAPACITY',?),('PHONE_CAPACITY_AT',?)").run(JSON.stringify({freeSlots:1}),String(now));
  const start=(await box.load('endpoints/startTurn.js')).default;
  const input={text:'вопрос',conversationId:11,requestId:'recover-1'}, ctx={initData:{user:{id:101}}};
  const created=await start(input,ctx); assert.equal(created.jobStatus,'queued');
  const {dispatchJob}=await box.load('lib/jobDispatch.js');
  assert.equal((await dispatchJob({send:async()=>{throw Error('phone unavailable');}})).reason,'uncertain');
  let job=db.prepare('SELECT * FROM jobs').get(); const attempt=job.attempt_id;
  assert.equal(job.status,'dispatching'); assert.ok(attempt);
  const {recoverAttempts}=await box.load('lib/jobRecovery.js');
  await recoverAttempts({now:now+400000,reconcile:async()=>{throw Error('dispatching нельзя сверять');}});
  assert.equal(db.prepare('SELECT status FROM jobs').get().status,'dispatching');
  // Телефон подтвердил запуск прежней попытки.
  db.prepare("UPDATE jobs SET status='running' WHERE job_id=? AND attempt_id=?").run(job.job_id,attempt);
  await recoverAttempts({now:now+400000,reconcile:async identity=>{assert.equal(identity.attemptId,attempt);return 'unknown';}});
  job=db.prepare('SELECT * FROM jobs').get(); assert.equal(job.attempt_id,attempt); assert.equal(job.status,'running');
  await recoverAttempts({now:now+800000,reconcile:async()=> 'absent'});
  job=db.prepare('SELECT * FROM jobs').get(); assert.equal(job.status,'queued'); assert.equal(job.attempt_id,null);
  assert.equal(db.prepare('SELECT state FROM job_attempts WHERE attempt_id=?').get(attempt).state,'fenced');
  db.prepare("UPDATE jobs SET available_at=NULL").run();
  let retry; assert.equal((await dispatchJob({send:async command=>{retry=command;return {ok:true};}})).dispatched,true);
  assert.notEqual(retry.attemptId,attempt);
  assert.equal((await start(input,ctx)).turnId,created.turnId);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='user'").get().n,1);
 } finally {box.cleanup();}
});

test('отсутствие флага приёма не создаёт новое задание', async () => {
 const box=await createDispatchSqliteSandbox();
 try {
  const db=box.db;
  db.exec("INSERT INTO users(id,tg_id) VALUES(1,101); INSERT INTO conversations(id,user_id,tg_id,history_version) VALUES(11,1,101,0); INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1')");
  const start=(await box.load('endpoints/startTurn.js')).default;
  await assert.rejects(start({text:'вопрос',conversationId:11,requestId:'paused'}, {initData:{user:{id:101}}}), e=>e.code==='QUEUE_PAUSED');
  assert.equal(db.prepare('SELECT count(*) n FROM jobs').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,0);
 } finally {box.cleanup();}
});
