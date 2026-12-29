import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox } from "./helpers/tgcloud-sandbox.js";

test("диспетчер учитывает занятые места и возраст при выборе", async () => {
  const sandbox = await createSandbox();
  try {
    const { rankJobs } = await sandbox.import("lib/jobDispatch.js");
    const now = 2_000_000;
    const jobs = [ {jobId:"a",tgId:1,createdAt:now-1000}, {jobId:"b",tgId:2,createdAt:now-500} ];
    assert.equal(rankJobs(jobs, [{tgId:1}], now)[0].jobId, "b");
    jobs[0].createdAt = now - 900_000;
    assert.equal(rankJobs(jobs, [{tgId:1}], now)[0].jobId, "a");
    jobs[0].availableAt = now + 1;
    assert.deepEqual(rankJobs(jobs, [], now).map(j => j.jobId), ["b"]);
  } finally { sandbox.cleanup(); }
});
import { createRequestAuthorizer } from "../phone/agent.mjs";
import { reset } from "./helpers/tgcloud-sandbox.js";

test("сверка по защищённому каналу не принимает отсутствие без блокировки", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({settings:[{key:"PHONE_RELAY_URL", value:"https://example.trycloudflare.com"}]});
    const authorize = createRequestAuthorizer();
    let response = {ok:true,state:"absent"};
    state.fetchHandler = async (url, init) => {
      const request = authorize({relaySecret:"a".repeat(64)}, init.method, new URL(url).pathname, Buffer.from(init.body));
      assert.equal(JSON.parse(request.body).type, "job_status");
      const body = request.encryptResponse(200, Buffer.from(JSON.stringify(response)));
      return { ok:true, status:200, async text() {return body;} };
    };
    const { reconcileJobAttempt } = await sandbox.import("lib/relay.js");
    const id = {jobId:"j",tgId:1,conversationId:2,attemptId:"a"};
    assert.equal(await reconcileJobAttempt(id), "unknown");
    response = {ok:true,state:"absent",fenced:true};
    assert.equal(await reconcileJobAttempt(id), "absent");
    response = {ok:true,state:"active"};
    assert.equal(await reconcileJobAttempt(id), "active");
    state.fetchHandler = async () => {throw new Error("network");};
    assert.equal(await reconcileJobAttempt(id), "unknown");
  } finally { sandbox.cleanup(); }
});
import { DatabaseSync } from "node:sqlite";

test("срок вопроса считается с записи карточки и не отменяет сохранённый ответ", async () => {
  const sandbox = await createSandbox(); const db = new DatabaseSync(":memory:");
  try {
    const {EXPIRE_QUESTION_SQL, CANCEL_EXPIRED_SQL} = await sandbox.import("lib/jobRecovery.js");
    db.exec(`CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,attempt_id TEXT,status TEXT,error TEXT,question TEXT,updated_at INTEGER);
      CREATE TABLE job_attempts(attempt_id TEXT,job_id TEXT,tg_id INTEGER,conversation_id INTEGER,state TEXT,updated_at INTEGER);
      INSERT INTO jobs VALUES ('a',1,2,'x','waiting_question',NULL,'{"storedAt":100,"state":"asked"}',100),
        ('b',1,3,'y','waiting_question',NULL,'{"storedAt":100,"state":"answered"}',100),
        ('c',1,4,'z','waiting_question',NULL,'{"state":"asked"}',100);
      INSERT INTO job_attempts VALUES ('x','a',1,2,'reserved',100);`);
    const expire=db.prepare(EXPIRE_QUESTION_SQL), cancel=db.prepare(CANCEL_EXPIRED_SQL);
    assert.equal(expire.run({now:600099,cutoff:99}).changes,0);
    assert.equal(expire.run({now:600100,cutoff:100}).changes,1);
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='b'").get().status,'waiting_question');
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='c'").get().status,'waiting_question');
    assert.equal(cancel.run({now:600100}).changes,1);
    assert.equal(db.prepare("SELECT state FROM job_attempts").get().state,'cancel_pending');
    assert.equal(expire.run({now:600101,cutoff:101}).changes,0);
  } finally { db.close(); sandbox.cleanup(); }
});

test("потерянное подтверждение и сутки офлайна не перевыдают попытку", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({jobs:[{jobId:"j",tgId:1,conversationId:2,attemptId:"a",eventSeq:0,status:"dispatching",leaseUntil:1}],
      job_attempts:[{jobId:"j",tgId:1,conversationId:2,attemptId:"a",state:"reserved"}]});
    const { recoverAttempts, ATTEMPT_LEASE_MS } = await sandbox.import("lib/jobRecovery.js").then(async m => ({...m,...await sandbox.import("lib/jobDispatch.js")}));
    let now = 1_000_000;
    for (let i=0;i<300;i++) { await recoverAttempts({now,reconcile:async () => "unknown"}); now += ATTEMPT_LEASE_MS; }
    assert.equal(state.tables.get("jobs")[0].attemptId,"a");
    assert.equal(state.tables.get("jobs")[0].status,"dispatching");
    await recoverAttempts({now,reconcile:async () => "absent"});
    assert.equal(state.tables.get("jobs")[0].status,"queued");
    assert.equal(state.tables.get("jobs")[0].attemptId,null);
    assert.equal(state.tables.get("job_attempts")[0].state,"fenced");
  } finally { sandbox.cleanup(); }
});

test("подготовленная запись доставки не захватывается до done", async () => {
  const sandbox = await createSandbox(); const db = new DatabaseSync(":memory:");
  try {
    const { CLAIM_DELIVERY_SQL } = await sandbox.import("lib/jobDelivery.js");
    db.exec(`CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT);
      CREATE TABLE job_deliveries(delivery_id TEXT,job_id TEXT,tg_id INTEGER,conversation_id INTEGER,state TEXT,attempts INTEGER,updated_at INTEGER,next_attempt_at INTEGER);
      INSERT INTO jobs VALUES('j',1,2,'result_ready');
      INSERT INTO job_deliveries VALUES('d','j',1,2,'pending',0,0,NULL);`);
    const claim=db.prepare(CLAIM_DELIVERY_SQL), p={deliveryId:'d',jobId:'j',tgId:1,conversationId:2,now:100};
    assert.equal(claim.run(p).changes,0);
    assert.equal(db.prepare('SELECT state FROM job_deliveries').get().state,'pending');
    db.exec("UPDATE jobs SET status='done'");
    assert.equal(claim.run(p).changes,1);
    assert.equal(claim.run(p).changes,0);
  } finally { db.close(); sandbox.cleanup(); }
});
import fs from "node:fs";
test("31 задание не блокирует другую учётную запись при единственном месте", () => {
  const source = fs.readFileSync(new URL("../tgcloud/lib/jobDispatch.js", import.meta.url), "utf8");
  const match = source.match(/const ordered = await db\.all\(sql`([\s\S]*?)`\)/);
  assert.ok(match);
  const query = match[1].replaceAll("${now}", ":now");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE jobs(job_id TEXT,tg_id INTEGER,conversation_id INTEGER,status TEXT,available_at INTEGER,created_at INTEGER);
      CREATE TABLE job_attempts(attempt_id TEXT,tg_id INTEGER,created_at INTEGER,state TEXT);`);
    const insert=db.prepare("INSERT INTO jobs VALUES (?,?,?,'queued',NULL,?)");
    for(let i=0;i<31;i++) insert.run(`j${String(i).padStart(2,'0')}`,1,i+1,1000+i);
    insert.run('other',2,99,1001);
    const pick=db.prepare(query);
    assert.equal(pick.get({now:2000}).jobId,'j00');
    db.exec("UPDATE jobs SET status='done' WHERE job_id='j00'; INSERT INTO job_attempts VALUES('a',1,2000,'reserved')");
    assert.equal(pick.get({now:2001}).jobId,'other');
  } finally { db.close(); }
});

test("обычный формат используется только после подтверждённой ошибки разметки", async () => {
  const sandbox = await createSandbox();
  try {
    const {sendDeliveryMessage} = await sandbox.import("lib/jobDelivery.js"); let calls=0;
    const plain=async input => { calls++; return input; };
    const result=await sendDeliveryMessage({tgId:1,text:'текст',rich:async()=>{throw {error_code:400,description:"can't parse entities"};},plain});
    assert.equal(result.text,'текст'); assert.equal(calls,1);
    await assert.rejects(sendDeliveryMessage({tgId:1,text:'текст',rich:async()=>{throw new Error('timeout');},plain}));
    assert.equal(calls,1);
  } finally { sandbox.cleanup(); }
});
import { createDispatchSqliteSandbox } from "./helpers/dispatch-sqlite-sandbox.mjs";
import { DurableJobStore, EventJournal, createJobRuntime, runTask, controllers } from "../phone/agent.mjs";
import os from "node:os"; import path from "node:path";

test("сквозной SQLite: подготовка, выдача, телефон, фиксация и доставка", {timeout:15000}, async () => {
  const box=await createDispatchSqliteSandbox(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-phone-'));
  const originalFetch=globalThis.fetch;
  try {
    const db=box.db, now=Date.now(), snapshot={payload:{kind:'chat',model:'test',messages:[{role:'user',content:'вопрос'}],opts:{},files:[],messageId:7,skills:[],tools:[]}};
    db.prepare('INSERT INTO conversations (id,tg_id,history_version,deleting_at) VALUES (2,1,4,NULL)').run();
    db.prepare("INSERT INTO messages (id,tg_id,conversation_id,role,content,job_id) VALUES (7,1,2,'user','вопрос','j')").run();
    db.prepare("INSERT INTO jobs (job_id,tg_id,conversation_id,request_id,turn_id,status,event_seq,reserved_bytes,final_reserve_bytes,request_snapshot,created_at,updated_at) VALUES ('j',1,2,'r','t','preparing',0,20971520,16777216,?,?,?)").run(JSON.stringify({delivery:'telegram'}),now,now);
    db.prepare("INSERT INTO settings (key,value) VALUES ('PHONE_CAPACITY',?),('PHONE_CAPACITY_AT',?),('PHONE_TUNNEL_OK','1')").run(JSON.stringify({freeSlots:1}),String(now));
    const {activatePreparedJob}=await box.load('lib/jobPrepare.js');
    assert.equal((await activatePreparedJob({jobId:'j',tgId:1,conversationId:2,messageId:7,historyVersion:4,question:'вопрос',snapshot})).activated,true);
    const ingest=(await box.load('lib/jobIngestStandalone.js')).default;
    const store=new DurableJobStore(path.join(dir,'jobs')), journal=new EventJournal(path.join(dir,'events'));
    let finished; const done=new Promise(resolve=>{finished=resolve;});
    globalThis.fetch=async (url)=>{assert.match(String(url),/\/chat\/completions$/);const body='data: {"choices":[{"delta":{"content":"ответ"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';return new Response(body,{status:200,headers:{'content-type':'text/event-stream'}});};
    const runtime=createJobRuntime({store,journal,resources:()=>({freeBytes:4e9,totalBytes:8e9,cpuCount:4,load1:0}),run:async(task,ac)=>{try {await runTask(task,ac);} finally {finished();}},send:events=>ingest({events})});
    const {dispatchJob}=await box.load('lib/jobDispatch.js');
    assert.equal((await dispatchJob({send:async command=>{runtime.accept(command);return {ok:true,accepted:true};}})).dispatched,true);
    await done; await runtime.flush();
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='j'").get().status,'result_ready');
    const {finalizeJob}=await box.load('lib/jobFinalize.js');
    assert.equal((await finalizeJob({jobId:'j',tgId:1,conversationId:2})).linked,true);
    const {deliverJob}=await box.load('lib/jobDelivery.js'); let sent;
    assert.equal((await deliverJob({send:async msg=>{sent=msg;return {message_id:55};}})).sent,true);
    assert.equal(sent.text,'ответ');
    assert.equal(db.prepare("SELECT state FROM job_deliveries WHERE job_id='j'").get().state,'sent');
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE role='assistant'").get().n,1);
  } finally {globalThis.fetch=originalFetch;controllers.clear();box.cleanup();fs.rmSync(dir,{recursive:true,force:true});}
});

test("ответ на уточнение переживает потерю связи и повторяется без смены попытки", async () => {
  const box=await createDispatchSqliteSandbox();
  try {
    const db=box.db, now=Date.now(), question={nonce:'n',state:'answered',storedAt:now-1000,answeredAt:now,answers:['да']};
    db.prepare('INSERT INTO conversations(id,tg_id,history_version) VALUES (2,1,4)').run();
    db.prepare("INSERT INTO messages(id,tg_id,conversation_id,role,content) VALUES (7,1,2,'user','вопрос')").run();
    db.prepare("INSERT INTO jobs(job_id,tg_id,conversation_id,turn_id,status,attempt_id,event_seq,question,input_message_id,history_version,updated_at) VALUES('j',1,2,'t','waiting_question','a',1,?,7,4,?)").run(JSON.stringify(question),now);
    const {recoverAnsweredQuestion}=await box.load('lib/jobRecovery.js'); let calls=0;
    assert.equal((await recoverAnsweredQuestion({send:async()=>{calls++;throw Error('network');}})).accepted,false);
    assert.equal(JSON.parse(db.prepare("SELECT question FROM jobs WHERE job_id='j'").get().question).state,'answered');
    const result=await recoverAnsweredQuestion({send:async command=>{calls++;assert.deepEqual(command.answers,['да']);assert.equal(command.attemptId,'a');return {ok:true};}});
    assert.equal(result.accepted,true); assert.equal(calls,2);
    assert.equal(JSON.parse(db.prepare("SELECT question FROM jobs WHERE job_id='j'").get().question).state,'answered');
  } finally {box.cleanup();}
});
