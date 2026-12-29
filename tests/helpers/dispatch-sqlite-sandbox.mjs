import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const here=path.dirname(fileURLToPath(import.meta.url));
export async function createDispatchSqliteSandbox() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"dispatch-sqlite-"));
  const target=path.join(root,"tgcloud"); fs.cpSync(path.resolve(here,"../../tgcloud"),target,{recursive:true});
  fs.copyFileSync(path.join(here,"sdk-db-shim.mjs"),path.join(root,"sdk-db-shim.mjs"));
  fs.copyFileSync(path.join(here,"dispatch-sqlite-sdk-db.mjs"),path.join(root,"sdk-db.mjs"));
  fs.copyFileSync(path.join(here,"sdk-shim.mjs"),path.join(root,"sdk.mjs"));
  fs.writeFileSync(path.join(target,"lib/secrets.js"),'export const BOT_TOKEN="test"; export const RELAY_SECRET="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";');
  const sdk=pathToFileURL(path.join(root,"sdk.mjs")).href, dburl=pathToFileURL(path.join(root,"sdk-db.mjs")).href;
  const walk=dir=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.name.endsWith('.js')){let s=fs.readFileSync(p,'utf8');s=s.replace(/from\s+["']sdk\/db["']/g,`from "${dburl}"`).replace(/from\s+["']sdk["']/g,`from "${sdk}"`);fs.writeFileSync(p,s);}}};walk(target);
  const load=rel=>import(pathToFileURL(path.join(target,rel)).href);
  const schema=await load('schema.js'); const db=new DatabaseSync(':memory:'); globalThis.__DISPATCH_SQLITE__=db;
  for(const value of Object.values(schema)) if(value?.__table && value.__cols) {
    const cols=Object.values(value.__cols).map(c=>{let def='';if(c.defaultValue!==undefined){const d=c.defaultValue;def=' DEFAULT '+(d?.__sql ? d.strings.join('') : typeof d==='number' ? d : typeof d==='boolean' ? Number(d) : "'"+String(d).replaceAll("'","''")+"'");}return `"${c.name}" ${c.__pk ? (c.__auto ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY') : ''}${def}`;}); db.exec(`CREATE TABLE "${value.__table}" (${cols.join(',')})`);
  }
  db.exec(`CREATE UNIQUE INDEX msg_job_role ON messages(job_id,role); CREATE UNIQUE INDEX delivery_job ON job_deliveries(job_id); CREATE UNIQUE INDEX users_tg ON users(tg_id); CREATE UNIQUE INDEX conv_req ON conversations(tg_id,creation_request_id); CREATE UNIQUE INDEX jobs_req ON jobs(tg_id,request_id); CREATE UNIQUE INDEX jobs_turn ON jobs(turn_id); CREATE UNIQUE INDEX jobs_busy ON jobs(tg_id,conversation_id) WHERE status IN ('preparing','queued','dispatching','running','waiting_question','result_ready','finalizing');`);
  return {db,load,cleanup(){db.close();delete globalThis.__DISPATCH_SQLITE__;delete globalThis.__DISPATCH_AFTER_SQL__;fs.rmSync(root,{recursive:true,force:true});}};
}
