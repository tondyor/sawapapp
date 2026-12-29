import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {DurableJobStore,EventJournal,createJobRuntime,controllers,pendingAsks,JOB_INGEST_MODULE,availableJobSlots,runTask} from '../phone/agent.mjs';
const job = {type:'job',jobId:'job-1',tgId:123,conversationId:456,attemptId:'attempt-1',payload:{kind:'chat',model:'model',messages:[]}};
test('задание записывается до запуска, события доставляются после перезапуска', async () => {
  const dir=mkdtempSync(path.join(tmpdir(),'sawap-runtime-'));
  try {
    const store=new DurableJobStore(path.join(dir,'jobs'));
    const journal=new EventJournal(path.join(dir,'events'));
    let complete;
    const done=new Promise(r => {complete=r;});
    const first=createJobRuntime({store,journal,send:async()=>({acknowledged:[],discarded:[]}),run:async task=>{
      assert.equal(store.list().length,1);
      await task.eventEmitter({content:'hello'});
      await task.eventEmitter({done:true,result:{content:'hello'}});
      complete();
    }});
    assert.equal(first.accept(job),true);
    assert.equal(first.accept(job),false);
    await done;
    assert.equal(journal.events.length,2);
    const restoredStore=new DurableJobStore(path.join(dir,'jobs'));
    const restoredJournal=new EventJournal(path.join(dir,'events'));
    let sent;
    const second=createJobRuntime({store:restoredStore,journal:restoredJournal,run:async()=>assert.fail('terminal job reran'),send:async events=>{sent=events;return {acknowledged:events.map(e=>e.eventId),discarded:[]}}});
    second.recover();
    await second.flush();
    assert.deepEqual(sent.map(e=>e.seq),[1,2]);
    assert.equal(restoredStore.list().length,0);
    assert.equal(restoredJournal.events.length,0);
  } finally {controllers.clear();rmSync(dir,{recursive:true,force:true});}
});
test('чужая идентичность и неподдерживаемый payload отклоняются',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'sawap-store-'));
  try {const store=new DurableJobStore(dir);
    assert.throws(()=>store.accept({...job,payload:{...job.payload,tgId:999}}),/identity/);
    assert.throws(()=>store.accept({...job,payload:{...job.payload,manageToken:'secret'}}),/unsupported/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('встроенный приёмник совпадает с серверным исходником', () => {
  assert.equal(JOB_INGEST_MODULE, readFileSync(new URL('../tgcloud/lib/jobIngestStandalone.js', import.meta.url), 'utf8').replaceAll('\r\n','\n'));
});
test('после подтверждения финала незавершённое удаление задания восстанавливается', async () => {
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-recover-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs')); const journal=new EventJournal(path.join(dir,'events'));
  store.accept(job);
  journal.append({jobId:job.jobId,tgId:job.tgId,conversationId:job.conversationId,attemptId:job.attemptId,seq:1,eventId:'attempt-1:1',type:'final',text:'done',result:{content:'done'}});
  journal.acknowledge({acknowledged:['attempt-1:1']});
  const runtime=createJobRuntime({store,journal,check:async()=>assert.fail('unexpected check'),run:async()=>assert.fail('unexpected rerun')});
  runtime.recover(); assert.equal(store.count(),0);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('восстановление не запускает ожидание уточнения и отменённые задания', async () => {
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-check-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs')); const journal=new EventJournal(path.join(dir,'events')); store.accept(job);
  let calls=0;
  const runtime=createJobRuntime({store,journal,check:async()=>{calls++;return {state:'wait'}},run:async()=>assert.fail('waiting job restarted')});
  runtime.recover(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1); assert.equal(store.count(),1);
 } finally {controllers.clear();rmSync(dir,{recursive:true,force:true});}
});
test('нагрузка и память ограничивают выдачу слотов', () => {
 const base={maxJobs:4,occupied:0,totalBytes:8*1024**3,freeBytes:4*1024**3,cpuCount:4,load1:1};
 assert.equal(availableJobSlots(base),4);
 assert.equal(availableJobSlots({...base,load1:4.1}),1);
 assert.equal(availableJobSlots({...base,freeBytes:200*1024**2}),0);
 assert.equal(availableJobSlots({...base,load1:7}),0);
});

test('неподтверждённые события остаются для повтора', async () => {
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-retry-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs')); const journal=new EventJournal(path.join(dir,'events')); store.accept(job);
  journal.append({jobId:job.jobId,tgId:job.tgId,conversationId:job.conversationId,attemptId:job.attemptId,seq:1,eventId:'attempt-1:1',type:'final',text:'done'});
  let count=0;
  const runtime=createJobRuntime({store,journal,send:async events=>{count++;return {acknowledged:count===1?[]:events.map(e=>e.eventId),discarded:[]}}});
  await runtime.flush(); assert.equal(store.count(),1); assert.equal(journal.events.length,1);
  await runtime.flush(); assert.equal(store.count(),0); assert.equal(journal.events.length,0);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('ответ на уточнение связан с владельцем, диалогом и попыткой', () => {
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-answer-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs')); const journal=new EventJournal(path.join(dir,'events')); store.accept(job);
  let resolved=false;
  store.saveAsk(job.attemptId,{nonce:'q',messages:[],toolCallId:'call',round:0,toolBudget:40000});
  pendingAsks.set(job.jobId,{nonce:'q',taskNonce:job.attemptId,resolve:()=>{resolved=true}});
  const runtime=createJobRuntime({store,journal});
  const command={jobId:job.jobId,attemptId:job.attemptId,tgId:job.tgId,conversationId:job.conversationId,nonce:'q',answers:[]};
  assert.equal(runtime.resolveAnswer({...command,tgId:999}),false); assert.equal(resolved,false);
  assert.equal(runtime.resolveAnswer({...command,attemptId:'old'}),false);
  assert.equal(runtime.resolveAnswer(command),true); assert.equal(resolved,true);
 } finally {pendingAsks.clear();rmSync(dir,{recursive:true,force:true});}
});

test('отсутствующая попытка блокируется и после перезапуска не принимается', () => {
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-fence-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs')); const journal=new EventJournal(path.join(dir,'events'));
  const runtime=createJobRuntime({store,journal});
  assert.equal(runtime.status(job),process.platform === 'win32' ? 'unknown' : 'absent');
  const restored=new DurableJobStore(path.join(dir,'jobs'));
  assert.throws(()=>restored.accept(job),/blocked/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('runTask передаёт восстановленный ответ уточнения модели', async () => {
 let body; const server=http.createServer(async (req,res)=>{let raw=''; for await(const c of req) raw+=c; body=JSON.parse(raw); res.writeHead(200,{'Content-Type':'text/event-stream'}); res.end('data: {"choices":[{"delta":{"content":"готово"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r)); process.env.SAWAP_NVIDIA_BASE=`http://127.0.0.1:${server.address().port}`;
 try {
  const events=[]; await runTask({kind:'chat',turnId:'recover',nonce:'attempt',model:'test',messages:[],eventEmitter:async e=>{events.push(e);return true},resumeAsk:{messages:[{role:'assistant',tool_calls:[{id:'call1',type:'function',function:{name:'ask_user',arguments:'{}'}}]}],toolCallId:'call1',round:0,toolBudget:40000,content:'',thinking:'',answers:['да']}});
  assert.equal(body.messages.at(-1).tool_call_id,'call1'); assert.deepEqual(JSON.parse(body.messages.at(-1).content).answers,['да']); assert.equal(events.find(e=>e.done).result.content,'готово');
 } finally {delete process.env.SAWAP_NVIDIA_BASE;server.close();}
});
test('переполнение события сохраняет компактную терминальную ошибку',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-overflow-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs'));const journal=new EventJournal(path.join(dir,'events'),{maxEventBytes:512});
  let ended;const done=new Promise(r=>{ended=r});
  const runtime=createJobRuntime({store,journal,run:async task=>{await task.eventEmitter({content:'x'.repeat(2000)});ended()}});
  runtime.accept(job);await done;assert.equal(journal.events.length,1);assert.equal(journal.events[0].type,'error');assert.equal(journal.events[0].text,undefined);
 }finally{controllers.clear();rmSync(dir,{recursive:true,force:true})}
});
test('заполнение очереди прогрессом сохраняет место терминальной ошибке',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sawap-reserve-'));
 try {
  const store=new DurableJobStore(path.join(dir,'jobs'));const journal=new EventJournal(path.join(dir,'events'),{maxEvents:4,maxActive:1,maxEventBytes:512,maxBytes:4096});
  let ended;const done=new Promise(r=>{ended=r});
  const runtime=createJobRuntime({store,journal,run:async (task,ac)=>{for(let i=0;i<10&&!ac.signal.aborted;i++)await task.eventEmitter({content:'a'});ended()}});
  runtime.accept(job);await done;assert.equal(journal.events.at(-1).type,'error');assert.equal(journal.events.at(-1).text,undefined);
 }finally{controllers.clear();rmSync(dir,{recursive:true,force:true})}
});
