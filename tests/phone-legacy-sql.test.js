import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {INGEST_MODULE} from '../phone/agent.mjs';
import {createDispatchSqliteSandbox} from './helpers/dispatch-sqlite-sandbox.mjs';
import {phoneSqlite} from './helpers/phone-sqlite.mjs';
test('служебные сводки ограничены владельцем и версией в SQLite',async()=>{
 const box=await createDispatchSqliteSandbox(); const dir=mkdtempSync(path.join(tmpdir(),'phone-sql-'));
 try {
  const dburl=pathToFileURL(path.resolve('tests/helpers/dispatch-sqlite-sdk-db.mjs')).href;
  const sdk=pathToFileURL(path.join(dir,'sdk.mjs')).href;
  writeFileSync(path.join(dir,'sdk.mjs'),`import {db as base} from ${JSON.stringify(dburl)}; export const db={...base,insert(){return {values(){return this},onConflictDoUpdate(){return this},async run(){}}}}; export const api={};`);
  const code=INGEST_MODULE.replaceAll('from "sdk/db"',`from ${JSON.stringify(dburl)}`).replaceAll('from "sdk"',`from ${JSON.stringify(sdk)}`);
  const file=path.join(dir,'ingest.mjs');writeFileSync(file,code);const ingest=(await import(pathToFileURL(file).href)).default;
  box.db.exec("INSERT INTO conversations (id,tg_id,history_version,deleting_at,summary) VALUES (10,1,3,NULL,'old'),(20,2,3,NULL,'other')");
  box.db.exec("UPDATE conversations SET summary_attempt='current' WHERE id=10");
  await ingest({kind:'summary',attemptNonce:'current',done:true,convId:10,tgId:2,historyVersion:3,result:{content:'bad'}});
  await ingest({kind:'summary',attemptNonce:'current',done:true,convId:10,tgId:1,historyVersion:2,result:{content:'stale'}});
  assert.equal(box.db.prepare('SELECT summary FROM conversations WHERE id=10').get().summary,'old');
  await ingest({kind:'summary',attemptNonce:'current',done:true,convId:10,tgId:1,historyVersion:3,result:{content:'good'}});
  assert.equal(box.db.prepare('SELECT summary FROM conversations WHERE id=10').get().summary,'good');
  assert.equal(box.db.prepare('SELECT summary FROM conversations WHERE id=20').get().summary,'other');
 } finally {box.cleanup();rmSync(dir,{recursive:true,force:true});}
});
test('портрет записывается только при неизменном полном снимке диалогов',async()=>{
 const b=await phoneSqlite();try{
  b.db.exec("INSERT INTO users(id,tg_id,portrait_version,portrait) VALUES(1,42,5,'old'); UPDATE conversations SET summary='first',title='one',updated_at=10 WHERE id=1; INSERT INTO conversations(id,tg_id,history_version,deleting_at,summary,title,updated_at) VALUES(2,42,2,NULL,'second','two',20),(3,99,1,NULL,'private','other',10)");
  const snapshot=()=>b.db.prepare("SELECT COALESCE(json_group_array(json_array(id,history_version,title,summary,updated_at,deleting_at)),'[]') AS value FROM (SELECT id,history_version,title,summary,updated_at,deleting_at FROM conversations WHERE tg_id=42 ORDER BY id)").get().value;
  const base={kind:'portrait',done:true,tgId:42,portraitVersion:5,portraitSnapshot:snapshot(),result:{content:'new'}};
  b.db.exec("UPDATE conversations SET summary='changed',history_version=3 WHERE id=2");
  assert.equal((await b.ingest(base)).skip,'stale');assert.equal(b.db.prepare('SELECT portrait FROM users WHERE tg_id=42').get().portrait,'old');
  const valid={...base,portraitSnapshot:snapshot()}; assert.equal((await b.ingest(valid)).ok,true);assert.equal(b.db.prepare('SELECT portrait FROM users WHERE tg_id=42').get().portrait,'new');
  b.db.exec('UPDATE conversations SET deleting_at=99 WHERE id=2');assert.equal((await b.ingest(valid)).skip,'stale');
 }finally{b.close()}
});

test('портрет после изменения любого диалога не попадает в модель и заказывается обновление',async()=>{
 const b=await phoneSqlite();try {
  globalThis.__PHONE_TASKS__=[];
  b.db.exec("INSERT INTO users(id,tg_id,portrait_version,portrait,portrait_snapshot) VALUES(1,42,5,'portrait',NULL); UPDATE conversations SET summary='first',title='one',updated_at=10 WHERE id=1");
  const snapshot=b.db.prepare("SELECT COALESCE(json_group_array(json_array(id,history_version,title,summary,updated_at,deleting_at)),'[]') AS value FROM (SELECT id,history_version,title,summary,updated_at,deleting_at FROM conversations WHERE tg_id=42 ORDER BY id)").get().value;
  b.db.prepare('UPDATE users SET portrait_snapshot=? WHERE tg_id=42').run(snapshot);
  const read=await b.loadInline(await (await import('node:fs/promises')).readFile(new URL('../tgcloud/lib/portraitRead.js',import.meta.url),'utf8'),'readCurrentPortrait');
  assert.equal(await read(42),'portrait');
  b.db.exec("UPDATE conversations SET summary='changed',history_version=2 WHERE id=1");
  assert.equal(await read(42),null); assert.equal(globalThis.__PHONE_TASKS__[0][0],'digestProfile');
  assert.equal(await read(99),null);
 }finally{delete globalThis.__PHONE_TASKS__;b.close()}
});
test('старая попытка summary и checkpoint не перезаписывает новую при той же версии',async()=>{
 const b=await phoneSqlite();try {
  await b.ingest({kind:'summary',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'old',result:{content:'старое'}});
  await b.ingest({kind:'checkpoint',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'old',upto:9,result:{content:'старое'}});
  const before=b.db.prepare('SELECT summary,checkpoint FROM conversations WHERE id=1').get();assert.equal(before.summary,null);assert.equal(before.checkpoint,null);
  const x=await b.ingest({kind:'summary',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'a',result:{content:'новое'}});
  const y=await b.ingest({kind:'checkpoint',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'a',upto:9,result:{content:'новое'}});
  assert.equal(x.ok,true);assert.equal(y.ok,true);
 }finally{b.close()}
});
