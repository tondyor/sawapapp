import test from 'node:test';
import assert from 'node:assert/strict';
import {INSPECT_MODULE} from '../phone/agent.mjs';
import {phoneSqlite} from './helpers/phone-sqlite.mjs';
test('файл доступен только заданию владельца и нужного диалога',async()=>{const b=await phoneSqlite();try{
 b.db.exec("INSERT INTO conversations(id,tg_id,history_version,deleting_at) VALUES(2,42,1,NULL),(3,99,1,NULL)");
 b.db.exec("INSERT INTO jobs(job_id,tg_id,conversation_id,attempt_id,status) VALUES('job',42,1,'attempt','running')");
 b.db.exec(`INSERT INTO messages(id,tg_id,conversation_id,role,meta) VALUES(10,42,1,'user','{"attachments":[{"name":"own.txt","text":"own"}]}'),(11,42,2,'user','{"attachments":[{"name":"other.txt","text":"other"}]}'),(12,99,3,'user','{"attachments":[{"name":"secret.txt","text":"secret"}]}')`);
 const inspect=await b.loadInline(INSPECT_MODULE);const cmd={messageId:10,tgId:42,conversationId:1,jobId:'job',attemptId:'attempt'};
 const own=await inspect(cmd);assert.equal(own.ok,true);assert.equal(own.attachments[0].name,'own.txt');
 for(const change of [{messageId:11},{messageId:12},{tgId:99},{conversationId:2},{attemptId:'old'},{jobId:'other'}])assert.equal((await inspect({...cmd,...change})).ok,false);
 }finally{b.close()}});
