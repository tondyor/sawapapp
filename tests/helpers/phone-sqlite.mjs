import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {INGEST_MODULE} from '../../phone/agent.mjs';
import {createDispatchSqliteSandbox} from './dispatch-sqlite-sandbox.mjs';
export async function phoneSqlite() {
 const box=await createDispatchSqliteSandbox(); const dir=fs.mkdtempSync(path.join(os.tmpdir(),'phone-sql-'));
 const dburl=pathToFileURL(path.resolve('tests/helpers/dispatch-sqlite-sdk-db.mjs')).href;
 const sdk=pathToFileURL(path.join(dir,'sdk.mjs')).href;
 fs.writeFileSync(path.join(dir,'sdk.mjs'),`import {db as base} from ${JSON.stringify(dburl)}; export const api=new Proxy({}, {get:()=>async()=>{}}); export const cache={async add(){return true},async delete(){}}; export const tasks={async enqueue(...a){(globalThis.__PHONE_TASKS__ ??= []).push(a)}}; export const db={...base,insert(table){let v;return {values(x){v=x;return this},onConflictDoUpdate(){return this},async run(){globalThis.__DISPATCH_SQLITE__.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(v.key,v.value,Date.now());return {rowsAffected:1}}}}};`);
 const code=INGEST_MODULE.replaceAll('from "sdk/db"',`from ${JSON.stringify(dburl)}`).replaceAll('from "sdk"',`from ${JSON.stringify(sdk)}`);const file=path.join(dir,'ingest.mjs');fs.writeFileSync(file,code);
 const ingest=(await import(pathToFileURL(file).href)).default;
 box.db.exec("INSERT INTO conversations(id,tg_id,history_version,deleting_at,summary_attempt,checkpoint_attempt) VALUES(1,42,1,NULL,'a','a')");
 return {db:box.db,ingest,async loadInline(source, name="default"){const f=path.join(dir,`inline-${Math.random().toString(36).slice(2)}.mjs`);fs.writeFileSync(f,source.replaceAll('from "sdk/db"',`from ${JSON.stringify(dburl)}`).replaceAll('from "sdk"',`from ${JSON.stringify(sdk)}`));return (await import(pathToFileURL(f).href))[name]},close(){box.cleanup();fs.rmSync(dir,{recursive:true,force:true})}, seedTurn(ctx,status='generating'){box.db.prepare('INSERT INTO turns(turn_id,conversation_id,tg_id,status,llm_ctx,answer_text,updated_at) VALUES(?,?,?,?,?,?,?)').run('t',1,42,status,JSON.stringify(ctx),'',111)},turn(){const r=box.db.prepare("SELECT * FROM turns WHERE turn_id='t'").get();return {...r,llmCtx:JSON.parse(r.llm_ctx)}}};
}
