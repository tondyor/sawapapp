import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDispatchSqliteSandbox} from './helpers/dispatch-sqlite-sandbox.mjs';

const phases=[
 'UPDATE conversations SET history_version=',
 'UPDATE messages SET content=',
 'DELETE FROM message_files WHERE',
 'DELETE FROM messages WHERE',
 'UPDATE conversations SET summary=NULL',
 'INSERT INTO turns',
 "UPDATE jobs SET status=CASE WHEN coalesce(stop_requested"
];
const ctx=id=>({initData:{user:{id}}});
function seed(db){db.exec(`INSERT INTO users(id,tg_id) VALUES(1,101),(2,202);
 INSERT INTO conversations(id,user_id,tg_id,history_version,summary,checkpoint,checkpoint_upto) VALUES(11,1,101,4,'summary','checkpoint',12),(22,2,202,0,NULL,NULL,NULL);
 INSERT INTO messages(id,tg_id,conversation_id,role,content) VALUES(10,101,11,'user','старый вопрос'),(12,101,11,'assistant','старый ответ'),(20,202,22,'user','чужое');
 INSERT INTO message_files(message_id,tg_id,idx,kind,name,mime,size,text) VALUES(10,101,1,'file','a.txt','text/plain',3,'abc'),(12,101,1,'file','b.txt','text/plain',3,'xyz');
 INSERT INTO settings(key,value) VALUES('JOB_QUEUE_ENABLED','1'),('JOB_QUEUE_ACCEPTING','1');`);}

for(const mode of ['edit','regenerate']) test(`${mode}: восстановление после обрыва каждой SQL-фазы`, {timeout:30000}, async()=>{
 for(const phase of phases.filter(p=>mode==='edit' || !p.startsWith('UPDATE messages SET content='))){
  const box=await createDispatchSqliteSandbox();
  try{
   seed(box.db);
   const edit=(await box.load(`endpoints/${mode === 'edit' ? 'editMessage' : 'regenerate'}.js`)).default;
   const input=mode === 'edit' ? {messageId:10,content:'новый вопрос',requestId:'edit-1'} : {messageId:10,conversationId:11,requestId:'regen-1'};
   let tripped=false;
   globalThis.__DISPATCH_AFTER_SQL__=sql=>{if(!tripped && sql.startsWith(phase)){tripped=true;throw Error('simulated crash');}};
   await assert.rejects(edit(input,ctx(101)),/simulated crash/); assert.ok(tripped,phase);
   delete globalThis.__DISPATCH_AFTER_SQL__;
   const replay=await edit(input,ctx(101)); assert.equal(replay.status,'generating',phase);
   const job=box.db.prepare('SELECT * FROM jobs').get(); assert.equal(job.status,'queued',phase);
   assert.equal(box.db.prepare('SELECT content FROM messages WHERE id=10').get().content,mode === 'edit' ? 'новый вопрос' : 'старый вопрос');
   assert.equal(box.db.prepare('SELECT count(*) n FROM messages WHERE id=12').get().n,0);
   assert.equal(box.db.prepare('SELECT count(*) n FROM message_files WHERE message_id=12').get().n,0);
   assert.equal(box.db.prepare('SELECT text FROM message_files WHERE message_id=10').get().text,'abc');
   assert.equal(box.db.prepare('SELECT content FROM messages WHERE id=20').get().content,'чужое');
   assert.equal(box.db.prepare('SELECT history_version FROM conversations WHERE id=11').get().history_version,5);
   const payload=JSON.parse(job.input_snapshot).payload;
   assert.ok(JSON.stringify(payload).includes(mode === 'edit' ? 'новый вопрос' : 'старый вопрос')); assert.ok(!JSON.stringify(payload).includes('старый ответ'));
  }finally{box.cleanup();}
 }
});

test('чужое сообщение отклоняется и повторная генерация сохраняет вложение',async()=>{
 const box=await createDispatchSqliteSandbox();try{
  seed(box.db); const edit=(await box.load('endpoints/editMessage.js')).default;
  const regen=(await box.load('endpoints/regenerate.js')).default;
  await assert.rejects(edit({messageId:10,content:'x',requestId:'foreign'},ctx(202)),e=>e.code==='NOT_FOUND');
  await assert.rejects(regen({messageId:10,conversationId:11,requestId:'foreign'},ctx(202)),e=>e.code==='CONV_NOT_FOUND');
  const request={messageId:10,conversationId:11,requestId:'again'};
  const [a,b]=await Promise.all([regen(request,ctx(101)),regen(request,ctx(101))]);
  assert.equal(a.turnId,b.turnId); assert.equal(box.db.prepare('SELECT count(*) n FROM jobs').get().n,1);
  assert.equal(box.db.prepare('SELECT text FROM message_files WHERE message_id=10').get().text,'abc');
  assert.equal(box.db.prepare('SELECT count(*) n FROM messages WHERE id=12').get().n,0);
 }finally{box.cleanup();}
});

test('остановка или удаление во время подготовки не выдаёт задание',async()=>{
 for(const operation of ['stop','delete']){
  const box=await createDispatchSqliteSandbox();try{
   seed(box.db);const edit=(await box.load('endpoints/editMessage.js')).default;
   const stop=(await box.load('endpoints/stopTurn.js')).default;
   const remove=(await box.load('endpoints/deleteConversation.js')).default;
   let called=false;
   globalThis.__DISPATCH_AFTER_SQL__=async sql=>{
    if(!called && sql.startsWith('DELETE FROM message_files WHERE')){
     called=true;delete globalThis.__DISPATCH_AFTER_SQL__;
     const job=box.db.prepare('SELECT turn_id FROM jobs').get();
     if(operation==='stop') await stop({turnId:job.turn_id},ctx(101));
     else await remove({conversationId:11},ctx(101));
    }
   };
   await edit({messageId:10,content:'новый вопрос',requestId:'interrupted'},ctx(101));
   assert.ok(called);
   const job=box.db.prepare('SELECT status FROM jobs').get();
   if(operation==='stop') assert.equal(job.status,'stopped'); else assert.equal(job,undefined);
   assert.equal(box.db.prepare("SELECT count(*) n FROM jobs WHERE status='queued'").get().n,0);
   assert.equal(box.db.prepare('SELECT content FROM messages WHERE id=20').get().content,'чужое');
  }finally{box.cleanup();}
 }
});
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DurableJobStore,EventJournal,createJobRuntime,runTask,controllers} from '../phone/agent.mjs';

for (const mode of ['regenerate','edit']) test(`${mode}: вложение проходит телефон и итог возвращается в sweep`, {timeout:15000}, async()=>{
 const box=await createDispatchSqliteSandbox(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'rewind-phone-')),previousFetch=globalThis.fetch;
 try{
  const db=box.db;seed(db);db.prepare("INSERT INTO settings(key,value) VALUES('PHONE_CAPACITY',?),('PHONE_CAPACITY_AT',?),('PHONE_TUNNEL_OK','1')").run(JSON.stringify({freeSlots:1}),String(Date.now()));
  const endpoint=(await box.load(`endpoints/${mode === 'edit' ? 'editMessage' : 'regenerate'}.js`)).default;
  const started=await endpoint(mode === 'edit' ? {messageId:10,content:'новый вопрос',requestId:'complete'} : {messageId:10,conversationId:11,requestId:'complete'},ctx(101));
  let finish;const done=new Promise(resolve=>{finish=resolve;});let submitted;
  globalThis.fetch=async(url,init)=>{assert.match(String(url),/\/chat\/completions$/);submitted=JSON.parse(init.body);return new Response('data: {"choices":[{"delta":{"content":"новый ответ"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});};
  const ingest=(await box.load('lib/jobIngestStandalone.js')).default;
  const runtime=createJobRuntime({store:new DurableJobStore(path.join(dir,'jobs')),journal:new EventJournal(path.join(dir,'events')),resources:()=>({freeBytes:4e9,totalBytes:8e9,cpuCount:4,load1:0}),run:async(task,ac)=>{try{await runTask(task,ac);}finally{finish();}},send:events=>ingest({events})});
  const {dispatchJob}=await box.load('lib/jobDispatch.js');
  assert.equal((await dispatchJob({send:async command=>{assert.equal(command.payload.files[0].name,'a.txt');assert.equal(runtime.accept(command),true);return {ok:true};}})).dispatched,true);
  await done;await runtime.flush();assert.ok(JSON.stringify(submitted.messages).includes(mode === 'edit' ? 'новый вопрос' : 'старый вопрос'));assert.ok(!JSON.stringify(submitted.messages).includes('старый ответ'));
  const job=db.prepare('SELECT * FROM jobs').get();assert.equal(job.status,'result_ready');
  const {finalizeJob}=await box.load('lib/jobFinalize.js');assert.equal((await finalizeJob({jobId:job.job_id,tgId:101,conversationId:11})).linked,true);
  const sweep=(await box.load('endpoints/sweepTurns.js')).default;const out=await sweep({},ctx(101));
  assert.ok(JSON.stringify(out).includes('новый ответ'));assert.ok(JSON.stringify(out).includes(started.turnId));
 } finally {globalThis.fetch=previousFetch;controllers.clear();box.cleanup();fs.rmSync(dir,{recursive:true,force:true});}
});
