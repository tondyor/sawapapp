import { randomUUID } from "node:crypto";

// Этот модуль получает токен только от deploy.mjs, сам файлы секретов не читает.
if (process.env.SAWAP_MIGRATE_GUARD === "1") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, options = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.protocol !== "https:" || url.hostname !== "cloud.telegram.org" || url.port || url.username || url.password)
      throw new Error("Недопустимый адрес платформы");
    return originalFetch(input, { ...options, redirect: "error" });
  };
}

const diagnosticSource = String.raw`import { db, fetch } from "sdk";
import { sealRequest, openResponse } from "../lib/relayCrypto.js";
import { RELAY_SECRET } from "../lib/secrets.js";

export default async function(input) {
  const rows = await db.all("SELECT j.job_id,j.tg_id,j.conversation_id,j.attempt_id,j.input_snapshot,j.status,j.history_version,j.input_message_id,j.lease_until,j.request_id,j.request_snapshot,a.created_at AS attempt_created_at,a.state AS attempt_state,CASE WHEN c.id IS NOT NULL AND c.deleting_at IS NULL AND c.history_version=j.history_version THEN 1 ELSE 0 END AS conversation_valid,CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.id=j.input_message_id AND m.tg_id=j.tg_id AND m.conversation_id=j.conversation_id AND m.role='user') THEN 1 ELSE 0 END AS message_valid FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.creation_request_id=j.request_id LEFT JOIN job_attempts a ON a.attempt_id=j.attempt_id AND a.job_id=j.job_id AND a.tg_id=j.tg_id AND a.conversation_id=j.conversation_id WHERE j.tg_id=1707415385 AND j.turn_id=:turnId AND j.request_id LIKE 'rollout-smoke-%'", {":turnId":input.turnId});
  if (rows.length !== 1) return {stage:"job",error:"smoke_not_found"};
  const j = rows[0];
  let request, snapshot;
  try { request=JSON.parse(j.request_snapshot); } catch (_) { return {stage:"job",error:"invalid_snapshot"}; } try { snapshot=JSON.parse(j.input_snapshot); } catch (_) { snapshot=null; }
  if (!/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(j.request_id) || request?.request?.text !== "Сколько будет 2 + 2? Ответь одним числом.") return {stage:"job",error:"smoke_not_found"};
  const validStatus = ["preparing","queued","dispatching","running","waiting_question","result_ready","finalizing","done","error","stopped"].includes(j.status) ? j.status : null;
  const now = Date.now();
  const created = Number(j.attempt_created_at), lease = Number(j.lease_until);
  const payloadPresent = !!snapshot?.payload;
  const command = payloadPresent ? {type:"job",jobId:j.job_id,tgId:j.tg_id,conversationId:j.conversation_id,attemptId:j.attempt_id,payload:snapshot.payload} : null;
  const report = {stage:"job",jobStatus:validStatus,hasAttempt:typeof j.attempt_id === "string" && j.attempt_id.length > 0,attemptReserved:j.attempt_state === "reserved",attemptAgeSeconds:Number.isFinite(created) && created > 0 ? Math.max(0,Math.floor((now-created)/1000)) : null,leaseRemainingSeconds:Number.isFinite(lease) && lease > 0 ? Math.floor((lease-now)/1000) : null,dispatchStatus:j.status === "dispatching",conversationValid:j.conversation_valid === 1,messageValid:j.message_valid === 1,payloadPresent,payloadBytes:command ? new TextEncoder().encode(JSON.stringify(command)).length : null,relay:{stage:"url",httpStatus:null,encryptedValid:false,tunnelType:null,testStatus:null,redirectOption:"unverified",finalUrlMatches:null,error:null},health:null};
  const settings = await db.all("SELECT value FROM settings WHERE key='PHONE_RELAY_URL'");
  const url = typeof settings[0]?.value === "string" ? settings[0].value.replace(/\/+$/, "") : "";
  const match = /^https:\/\/[a-z0-9-]+\.(trycloudflare\.com|loca\.lt|localtunnel\.me)$/i.exec(url);
  if (!match) { report.relay.error="url_not_allowed"; return report; }
  report.relay.tunnelType = match[1].toLowerCase() === "trycloudflare.com" ? "cloudflare" : "localtunnel";
  function safeError(error) {
    const chain = [error,error?.cause,error?.cause?.cause].filter(Boolean);
    const text = chain.map(e => String(e?.message || "") + " " + String(e?.code || "") + " " + String(e?.name || "")).join(" ").toLowerCase();
    const knownCodes = ["ENOTFOUND","EAI_AGAIN","EAI_FAIL","ECONNREFUSED","ECONNRESET","ETIMEDOUT","CERT_HAS_EXPIRED","DEPTH_ZERO_SELF_SIGNED_CERT","UNABLE_TO_VERIFY_LEAF_SIGNATURE","ERR_TLS_CERT_ALTNAME_INVALID","ERR_INVALID_ARG_VALUE","ERR_INVALID_ARG_TYPE","UND_ERR_CONNECT_TIMEOUT"];
    const code = knownCodes.find(c => chain.some(e => e?.code === c) || text.includes(c.toLowerCase())) || null;
    const type = ["TypeError","Error","FetchError","AbortError","TimeoutError"].find(n => chain.some(e => e?.name === n)) || "other";
    let category = "other";
    if (/enotfound|eai_again|eai_fail|dns|name resolution|resolve host|getaddrinfo/.test(text)) category="dns";
    else if (/certificate|cert_|tls|ssl|handshake|self.signed/.test(text)) category="tls";
    else if (/redirect/.test(text) && /invalid|unsupported|not supported|unknown option|unrecognized/.test(text)) category="redirect_option";
    else if (/domain|host/.test(text) && /not allowed|disallowed|forbidden|blocked|denied|allowlist|whitelist/.test(text)) category="domain_restricted";
    else if (/timed? ?out|timeout|abort/.test(text)) category="timeout";
    else if (/econn|network|socket|fetch failed/.test(text)) category="network";
    const keywords=[];
    for (const term of ["dns","tls","ssl","certificate","redirect","unsupported","forbidden","blocked","timeout","network"]) if (text.includes(term)) keywords.push(term);
    return {type,code,category,keywords};
  }
  async function health(useRedirect) {
    const out = {httpStatus:null,version:null,ready:null,finalUrlMatches:null,error:null};
    let res;
    try {res=await fetch(url+"/health", {method:"GET",...(useRedirect ? {redirect:"error"} : {})});}
    catch (error) {out.error=safeError(error); return out;}
    out.httpStatus=Number.isInteger(res.status) ? res.status : null;
    out.finalUrlMatches=typeof res.url === "string" ? res.url === url+"/health" : null;
    if (out.finalUrlMatches !== true) {out.error={type:"other",code:null,category:"final_url_unverified",keywords:[]}; return out;}
    if (!res.ok) {out.error={type:"other",code:null,category:"http",keywords:[]}; return out;}
    try {
      const data=JSON.parse(await res.text());
      out.version=typeof data?.v === "string" && /^(?:sawap-agent-)?v?[0-9]+(?:\.[0-9]+){0,3}$/.test(data.v) ? data.v : null;
      out.ready=typeof data?.ready === "boolean" ? data.ready : null;
    } catch (_) {out.error={type:"other",code:null,category:"response_invalid",keywords:[]};}
    return out;
  }
  async function probe(useRedirect) {
    const out={stage:"seal",httpStatus:null,encryptedValid:false,finalUrlMatches:null,testStatus:null,error:null};
    try {
      const randomHex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2,"0")).join("");
      const fake = {type:"job_status",jobId:"diagnostic-"+randomHex(24),tgId:1707415385,conversationId:parseInt(randomHex(6),16)+1,attemptId:randomHex(24)};
      const envelope=await sealRequest(RELAY_SECRET,"/task",fake);
      out.stage="fetch";
      const res=await fetch(url+"/task",{method:"POST",...(useRedirect ? {redirect:"error"} : {}),headers:{"Content-Type":"application/json"},body:JSON.stringify(envelope)});
      out.httpStatus=Number.isInteger(res.status) ? res.status : null;
      out.finalUrlMatches=typeof res.url === "string" ? res.url === url+"/task" : null;
      if (out.finalUrlMatches !== true) {out.error={type:"other",code:null,category:"final_url_unverified",keywords:[]}; return out;}
      out.stage="response_json";
      let body; try {body=JSON.parse(await res.text());} catch (_) {out.error={type:"other",code:null,category:"response_invalid",keywords:[]}; return out;}
      out.stage="decrypt";
      let text; try {text=await openResponse(RELAY_SECRET,"/task",envelope,res.status,body);} catch (_) {out.error={type:"other",code:null,category:"response_authentication_failed",keywords:[]}; return out;}
      out.encryptedValid=true;
      if (!res.ok) {out.error={type:"other",code:null,category:"http",keywords:[]}; return out;}
      out.stage="test_status";
      let answer; try {answer=JSON.parse(text);} catch (_) {out.error={type:"other",code:null,category:"response_invalid",keywords:[]}; return out;}
      if (answer?.ok !== true || !["active","terminal","absent","unknown"].includes(answer.state)) {out.error={type:"other",code:null,category:"response_invalid",keywords:[]}; return out;}
      out.testStatus=answer.state;
      out.stage="complete";
    } catch (error) {out.error=out.stage === "seal" ? {type:"other",code:null,category:"seal_failed",keywords:[]} : safeError(error);}
    return out;
  }
  report.health={withRedirectError:await health(true),withoutRedirectOption:await health(false)};
  report.relay.withRedirectError=await probe(true);
  if (report.relay.withRedirectError.stage !== "complete" && report.health.withoutRedirectOption.error === null) report.relay.withoutRedirectOption=await probe(false);
  return report;
}
`;

const recoverySource = String.raw`import { db } from "sdk";
import { and, eq, lte, sql } from "sdk/db";
import { jobs } from "../schema.js";
import recoveryModule from "../tasks/jobRecover.js";

function safeError(e) {
  const message=String(e?.message || "").toLowerCase();
  const type=["TypeError","ReferenceError","RangeError","Error"].includes(e?.name) ? e.name : "unknown";
  const code=["SQLITE_ERROR","SQLITE_BUSY","SQLITE_RANGE","SQLITE_MISUSE"].includes(e?.code) ? e.code : null;
  const reason=/no such column/.test(message) ? "missing_column" : /no such table/.test(message) ? "missing_table" : /not a function/.test(message) ? "not_a_function" : /syntax error/.test(message) ? "syntax" : /bind|parameter/.test(message) ? "parameter" : "unclassified";
  const keywords=["date","number","timestamp","integer","bind","parameter","function","type","invalid","unsupported","string","object","undefined","null","undefined is not an object","cannot convert","gettime","toISOString","mapToDriverValue"];
  const details=keywords.filter(k=>message.includes(k.toLowerCase()));
  const valueType=typeof e;
  const causeType=e?.cause == null ? null : typeof e.cause;
  const messageType=typeof e?.message;
  return {type,code,reason,keywords:details,valueType,causeType,messageType};
}
export default async function(input) {
  const owner=1707415385;
  const rows=await db.all("SELECT j.request_id,j.request_snapshot,j.lease_until FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.creation_request_id=j.request_id WHERE j.tg_id=:owner AND j.turn_id=:turnId AND j.request_id LIKE 'rollout-smoke-%'",{":owner":owner,":turnId":input.turnId});
  if (rows.length !== 1) return {error:"smoke_not_found"};
  const row=rows[0];
  let request; try {request=JSON.parse(row.request_snapshot);} catch (_) {return {error:"smoke_not_found"};}
  if (!/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.request_id) || request?.request?.text !== "Сколько будет 2 + 2? Ответь одним числом.") return {error:"smoke_not_found"};
  const result={moduleLoad:{loaded:true,exportIsFunction:typeof recoveryModule === "function"},leaseComparison:null,columns:{},jsonType:null};
  const lease=Number(row.lease_until);
  if (row.lease_until != null && Number.isSafeInteger(lease) && lease > 0 && Number.isFinite(new Date(lease+1000).getTime())) {
    const cutoff=lease+1000;
    let sdkMatches=null, sqlMatches=null, sdkError=null, sqlError=null;
    try {const sdk=await db.select({turnId:jobs.turnId}).from(jobs).where(and(eq(jobs.tgId,owner),eq(jobs.turnId,input.turnId),lte(jobs.leaseUntil,new Date(cutoff)))).all(); sdkMatches=sdk.length === 1;} catch (e) {sdkError=safeError(e);}
    try {const sql=await db.all("SELECT count(*) AS n FROM jobs WHERE tg_id=:owner AND turn_id=:turnId AND lease_until<=:cutoff",{":owner":owner,":turnId":input.turnId,":cutoff":cutoff}); sqlMatches=Number(sql[0]?.n) === 1;} catch (e) {sqlError=safeError(e);}
    const comparisons={};
    async function compare(name,condition) {
      try {const found=await db.select({turnId:jobs.turnId}).from(jobs).where(and(eq(jobs.tgId,owner),eq(jobs.turnId,input.turnId),...(condition ? [condition()] : []))).all(); comparisons[name]={matches:found.length === 1,error:null};}
      catch (e) {comparisons[name]={matches:null,error:safeError(e)};}
    }
    await compare("base",null);
    await compare("lteNumber",()=>lte(jobs.leaseUntil,cutoff));
    await compare("eqNumber",()=>eq(jobs.leaseUntil,lease));
    await compare("sqlNumber",()=>__SQL_CONDITION__);
    result.leaseComparison={sdkMatches,sqlMatches,different:sdkMatches == null || sqlMatches == null ? null : sdkMatches !== sqlMatches,sdkError,sqlError,comparisons};
  }
  const required={
    jobs:["job_id","tg_id","conversation_id","turn_id","request_id","request_snapshot","attempt_id","event_seq","status","lease_until","input_message_id","history_version","updated_at","question","error","answer_text","answer_message_id"],
    job_attempts:["attempt_id","job_id","tg_id","conversation_id","state","created_at","updated_at"],
    turns:["turn_id","tg_id","conversation_id","status","answer_text","answer_message_id","updated_at"],
    conversations:["id","tg_id","creation_request_id","deleting_at","history_version"],
    messages:["id","tg_id","conversation_id","job_id","role","content"],
    settings:["key","value"],
    job_deliveries:["delivery_id","job_id","tg_id","conversation_id","state","updated_at"]
  };
  for (const [name,columns] of Object.entries(required)) {
    try {
      const actual=await db.all("SELECT name FROM pragma_table_info(:tableName)",{":tableName":name});
      const names=new Set(actual.map(x=>x.name));
      result.columns[name]={available:actual.length > 0,missing:columns.filter(c=>!names.has(c))};
    } catch (e) {result.columns[name]={available:null,error:safeError(e)};}
  }
  try {
    const values=await db.all("SELECT json_type('{\"canPull\":true}', '$.canPull') AS boolean_type, json_type('{\"storedAt\":7}', '$.storedAt') AS integer_type");
    result.jsonType={available:true,booleanRecognized:values[0]?.boolean_type === "true",integerRecognized:values[0]?.integer_type === "integer"};
  } catch (_) {result.jsonType={available:false,booleanRecognized:false,integerRecognized:false};}
  return result;
}`.replace("__SQL_CONDITION__", 'sql`${jobs.leaseUntil} <= ${cutoff}`');

const source = `import { db } from "sdk";
import { table, integer, text, boolean, eq } from "sdk/db";
const users = table("users", { tgId: integer("tg_id"), name: text("name"), lastName: text("last_name"), username: text("username"), languageCode: text("language_code"), photoUrl: text("photo_url"), isPremium: boolean("is_premium") });
export default async function(input) {
  const all = (query, params) => db.all(query, params);
  if (input.mode === "user") {
    const r = await db.select().from(users).where(eq(users.tgId, 1707415385)).get();
    if (!r) return null;
    return { id: 1707415385, ...(r.name != null ? {first_name:r.name} : {}), ...(r.lastName != null ? {last_name:r.lastName} : {}), ...(r.username != null ? {username:r.username} : {}), ...(r.languageCode != null ? {language_code:r.languageCode} : {}), ...(r.photoUrl != null ? {photo_url:r.photoUrl} : {}), is_premium:!!r.isPremium };
  }
  if (input.mode === "flags") {
    if (input.enable) {
      await db.run("INSERT INTO settings (key,value,updated_at) VALUES ('JOB_QUEUE_ENABLED','1',unixepoch()),('JOB_QUEUE_ACCEPTING','1',unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at");
    } else {
      await db.run("INSERT INTO settings (key,value,updated_at) VALUES ('JOB_QUEUE_ACCEPTING','0',unixepoch()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at");
    }
    return { accepting:!!input.enable };
  }
  const has = await all("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='jobs'");
  const hasJobs = Number(has[0]?.n) === 1;
  if (input.mode === "status") {
    const entries = await all("SELECT key,value FROM settings WHERE key IN ('JOB_QUEUE_ENABLED','JOB_QUEUE_ACCEPTING','PHONE_AGENT_VERSION','PHONE_STATE','PHONE_STATE_AT','PHONE_CAPACITY','PHONE_CAPACITY_AT','PHONE_TUNNEL_OK','RELAY_LAST_SEEN','PHONE_RELAY_URL')");
    const s = Object.fromEntries(entries.map(r => [r.key,r.value]));
    let state = {}, cap = {}; try { state = JSON.parse(s.PHONE_STATE || "{}"); } catch (_) {} try { cap = JSON.parse(s.PHONE_CAPACITY || "{}"); } catch (_) {}
    const version = x => typeof x === 'string' && /^(?:sawap-agent-)?v?[0-9]+(?:\\.[0-9]+){0,3}$/.test(x) ? x : null;
    const age = x => { const n = Number(x); return Number.isFinite(n) && n > 0 ? Math.max(0,Math.floor((Date.now()-n)/1000)) : null; };
    const counts = rows => { const allowed = ["planning","generating","preparing","queued","dispatching","running","waiting_question","result_ready","finalizing","done","error","stopped"]; const out = {}; for (const r of rows) { const k = allowed.includes(r.status) ? r.status : "other"; out[k] = (out[k] || 0) + Number(r.n); } return out; };
    const number = x => typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
    const boolean = x => typeof x === "boolean" ? x : null;
    const safeZeroCodes = ["limits", "occupied", "memory", "cpu", "metrics", "secret"];
    const zero = typeof cap.reason === "string" && safeZeroCodes.includes(cap.reason) ? cap.reason : null;
    const ready = cap.ready === true || cap.ready === 1 ? true : cap.ready === false || cap.ready === 0 ? false : null;
    const turns = await all("SELECT status,count(*) AS n FROM turns WHERE status NOT IN ('done','error','stopped') GROUP BY status");
    const jobs = hasJobs ? await all("SELECT status,count(*) AS n FROM jobs GROUP BY status") : null;
    return { activeTurns:counts(turns), jobs:jobs === null ? null : counts(jobs), enabled:s.JOB_QUEUE_ENABLED === '1', accepting:s.JOB_QUEUE_ACCEPTING === '1', announcedVersion:version(s.PHONE_AGENT_VERSION), runningVersion:version(state.agentVersion), heartbeatAgeSeconds:age(s.RELAY_LAST_SEEN), stateAgeSeconds:age(s.PHONE_STATE_AT), capacityAgeSeconds:age(s.PHONE_CAPACITY_AT), freeSlots:number(cap.freeSlots), freeMiB:number(cap.freeMiB), totalMiB:number(cap.totalMiB), cpuCount:number(cap.cpuCount), load1:number(cap.load1), occupied:number(cap.occupied), ready, canPull:cap.canPull === true, pullStage:["idle","waiting","candidate","receiving","accepted"].includes(cap.pullStage) ? cap.pullStage : null, pullError:["none","query","snapshot","chunk","accept","transport"].includes(cap.pullError) ? cap.pullError : null, zero, tunnelOk:s.PHONE_TUNNEL_OK == null ? null : s.PHONE_TUNNEL_OK === '1', underSupervisor:boolean(state.underSupervisor), runShHasWakeLock:boolean(state.guards?.runShHasWakeLock), hasRelayUrl:!!s.PHONE_RELAY_URL };
  }
  if (input.mode === "smoke") {
    if (!hasJobs) return null;
    const rows = await all("SELECT j.status AS job_status,j.answer_text,j.conversation_id,j.request_id,j.turn_id,j.request_snapshot,j.job_id,j.attempt_id,j.event_seq,j.created_at,j.updated_at,j.lease_until,j.error,j.answer_message_id,t.status AS turn_status FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.creation_request_id=j.request_id LEFT JOIN turns t ON t.turn_id=j.turn_id AND t.tg_id=j.tg_id AND t.conversation_id=j.conversation_id WHERE j.tg_id=1707415385 AND (j.turn_id=:identity OR j.request_id=:identity) AND j.request_id LIKE 'rollout-smoke-%'", {":identity":input.identity});
    if (rows.length !== 1) return null;
    const r = rows[0];
    let snapshot; try { snapshot = JSON.parse(r.request_snapshot); } catch (_) { return null; }
    if (!/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.request_id) || snapshot?.request?.text !== "Сколько будет 2 + 2? Ответь одним числом.") return null;
    const m = await all("SELECT role,count(*) AS n FROM messages WHERE tg_id=1707415385 AND conversation_id=:id GROUP BY role", {":id":r.conversation_id});
    const attempts = await all("SELECT count(*) AS n FROM job_attempts WHERE job_id=:jobId AND conversation_id=:id AND tg_id=1707415385", {":jobId":r.job_id, ":id":r.conversation_id});
    const currentAttempt = await all("SELECT state FROM job_attempts WHERE attempt_id=:attemptId AND job_id=:jobId AND conversation_id=:id AND tg_id=1707415385", {":attemptId":r.attempt_id, ":jobId":r.job_id, ":id":r.conversation_id});
    const finalRows = await all("SELECT count(*) AS n FROM messages WHERE tg_id=1707415385 AND conversation_id=:id AND id=:messageId AND job_id=:jobId AND role='assistant' AND content=:answer", {":id":r.conversation_id, ":messageId":r.answer_message_id, ":jobId":r.job_id, ":answer":r.answer_text});
    const created = Number(r.created_at);
    const safeAttemptStates=["reserved","fenced","cancel_pending","cancelled","completed"];
    const errorCodes=["PAYLOAD_TOO_LARGE","OUTPUT_TOO_LARGE","QUESTION_TIMEOUT","QUEUE_FULL","CONVERSATION_BUSY"];
    const errorCategory=r.error == null || r.error === "" ? null : errorCodes.includes(r.error) ? r.error : "other";
    const validStatus = x => ["planning","generating","preparing","queued","dispatching","running","waiting_question","result_ready","finalizing","done","error","stopped"].includes(x) ? x : null;
    return {turnId:r.turn_id,requestId:r.request_id,jobStatus:validStatus(r.job_status),turnStatus:validStatus(r.turn_status),attemptCount:Number(attempts[0]?.n || 0),attemptStatus:safeAttemptStates.includes(currentAttempt[0]?.state) ? currentAttempt[0].state : null,leaseRemainingSeconds:r.lease_until != null && Number.isFinite(Number(r.lease_until)) ? Math.floor((Number(r.lease_until)-Date.now())/1000) : null,updatedAgeSeconds:r.updated_at != null && Number(r.updated_at) > 0 ? Math.max(0,Math.floor((Date.now()-Number(r.updated_at))/1000)) : null,errorCategory,eventSeq:r.event_seq != null && Number.isSafeInteger(Number(r.event_seq)) && Number(r.event_seq) >= 0 ? Number(r.event_seq) : null,ageSeconds:Number.isFinite(created) && created > 0 ? Math.max(0,Math.floor((Date.now()-created)/1000)) : null,hasError:r.error != null && String(r.error).length > 0,finalMessageMatches:r.answer_message_id == null || r.answer_text == null ? null : Number(finalRows[0]?.n) === 1,answer:r.answer_text, messages:{user:Number(m.find(x=>x.role==='user')?.n || 0),assistant:Number(m.find(x=>x.role==='assistant')?.n || 0)}};
  }
  throw new Error("Неизвестный режим");
}`;

export async function rollout(mode, token, arg, localSecret) {
  if (!/^app\d+:[A-Za-z0-9_-]+$/.test(token || "")) throw new Error("Нет корректного TGCLOUD_TOKEN");
  async function call(module, args, sources, ctx) {
    let response;
    try {
      response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/run`, {
        method:"POST", redirect:"error", headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
        body:JSON.stringify({module,args,...(sources ? {sources} : {}),...(ctx ? {ctx} : {})}),
      });
    } catch (_) { throw new Error("Платформа недоступна или отклонила перенаправление"); }
    let payload; try { payload = await response.json(); } catch (_) { throw new Error(`Некорректный ответ платформы HTTP ${response.status}`); }
    if (!response.ok || payload?.ok === false) {
      const code = typeof payload?.error_type === "string" && /^[A-Z0-9_]{1,60}$/.test(payload.error_type) ? `, код ${payload.error_type}` : "";
      const retry = Number(payload?.parameters?.retry_after);
      const delay = Number.isSafeInteger(retry) && retry > 0 && retry <= 86400 ? `, повтор через ${retry} с` : "";
      throw new Error(`Ошибка платформы HTTP ${response.status}${code}${delay}`);
    }
    if (!payload || payload.ok === false || !payload.result || !("result" in payload.result)) throw new Error("Платформа отклонила операцию");
    return payload.result.result;
  }
  const inspect = args => call("endpoints/rolloutControl", args, {"endpoints/rolloutControl":source});
  if (mode === "--prod-status") {
    const result = await inspect({mode:"status"});
    let secretModuleAvailable = false, secretAvailable = false, secretMatches = false;
    try {
      const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/get`, { redirect:"error", headers:{Authorization:`Bearer ${token}`} });
      if (response.ok) {
        const payload = await response.json();
        const code = payload?.result?.canonical_modules?.["lib/secrets"];
        if (typeof code === "string") {
          secretModuleAvailable = true;
          const match = /^export const RELAY_SECRET = "([0-9a-f]{64})";\s*$/m.exec(code);
          secretAvailable = !!match;
          secretMatches = !!match && /^[0-9a-f]{64}$/.test(localSecret || "") && match[1] === localSecret;
        }
      }
    } catch (_) {}
    let tasks = {inSync:null,pending:null,enabled:null,paused:null};
    try {
      const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/tasks`, {redirect:"error",headers:{Authorization:`Bearer ${token}`}});
      if (response.ok) {
        const payload = await response.json();
        const data = payload?.result;
        if (payload?.ok === true && data && typeof data === "object") {
          tasks.inSync = typeof data.in_sync === "boolean" ? data.in_sync : null;
          const pending = data.queue?.pending;
          tasks.pending = typeof pending === "number" && Number.isSafeInteger(pending) && pending >= 0 ? pending : null;
          if (data.schedules && typeof data.schedules === "object" && !Array.isArray(data.schedules)) {
            const rows = Object.entries(data.schedules).filter(([name, schedule]) => name.startsWith("job-") && schedule && typeof schedule === "object" && !Array.isArray(schedule));
            tasks.enabled = rows.filter(([,schedule]) => schedule.enabled !== false).length;
            tasks.paused = rows.filter(([,schedule]) => schedule.paused === true).length;
          }
        }
      }
    } catch (_) {}
    return {...result, tasks, relaySecretModuleAvailable:secretModuleAvailable, relaySecretAvailable:secretAvailable, relaySecretMatches:secretMatches};
  }
  if (mode === "--enable-queue" || mode === "--pause-queue") return inspect({mode:"flags",enable:mode === "--enable-queue"});
  // Однократное восстановление данных чатов (Этап 8): эндпоинт уже развёрнут,
  // сам гардит ADMIN_TG_IDS; ctx — владелец, как в smoke-прогоне.
  if (mode === "--repair-chats") {
    let deployed;
    try {
      const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/get`, {redirect:"error",headers:{Authorization:`Bearer ${token}`}});
      if (!response.ok) throw new Error("Не удалось получить развёрнутые модули");
      const payload = await response.json();
      const canonical = payload?.result?.canonical_modules;
      if (!canonical || typeof canonical !== "object" || Array.isArray(canonical) || typeof canonical["endpoints/adminRepairChats"] !== "string") throw new Error("Развёрнутый endpoint недоступен");
      deployed = Object.fromEntries(Object.entries(canonical).filter(([key,value]) => typeof value === "string" && /^[A-Za-z0-9_./-]+$/.test(key)));
    } catch (_) { throw new Error("Не удалось получить развёрнутые модули"); }
    return call("endpoints/adminRepairChats", {}, deployed,
      {initData:{user:{id:1707415385},auth_date:String(Math.floor(Date.now()/1000)),chat_type:"private"}});
  }
  if (mode === "--smoke-status") {
    if (!/^q-[0-9a-f-]{36}$/i.test(arg || "") && !/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(arg || "")) throw new Error("Некорректный идентификатор тестового хода");
    const result = await inspect({mode:"smoke",identity:arg});
    if (!result) throw new Error("Тестовый ход не найден");
    return result;
  }
  if (mode === "--inspect-recovery") {
    if (!/^q-[0-9a-f-]{36}$/i.test(arg || "")) throw new Error("Некорректный идентификатор тестового хода");
    let deployed;
    try {
      const response=await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/get`, {redirect:"error",headers:{Authorization:`Bearer ${token}`}});
      if (!response.ok) throw new Error("HTTP error");
      const payload=await response.json();
      const modules=payload?.result?.canonical_modules;
      if (!modules || typeof modules !== "object" || Array.isArray(modules) || typeof modules["tasks/jobRecover"] !== "string") throw new Error("Missing modules");
      deployed=Object.fromEntries(Object.entries(modules).filter(([key,value])=>typeof value === "string" && /^[A-Za-z0-9_./-]+$/.test(key)));
    } catch (_) { throw new Error("Не удалось получить развёрнутые модули"); }
    deployed["endpoints/inspectRecovery"]=recoverySource;
    let response;
    try {
      response=await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/run`,{method:"POST",redirect:"error",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({module:"endpoints/inspectRecovery",sources:deployed,args:{turnId:arg}})});
    } catch (_) {throw new Error("Платформа недоступна");}
    let payload; try {payload=await response.json();} catch (_) {throw new Error(`Некорректный ответ платформы HTTP ${response.status}`);}
    if (!response.ok || payload?.ok === false) {
      const detail=String(payload?.description || "");
      const moduleNames=Object.keys(deployed).filter(k=>k!=="lib/secrets").sort((a,b)=>b.length-a.length);
      const named=moduleNames.find(k=>detail.includes(k)) || null;
      const errorType=typeof payload?.error_type === "string" && /^[A-Z0-9_]{1,60}$/.test(payload.error_type) ? payload.error_type : null;
      const reason=/cannot find|not found|unresolved/i.test(detail) ? "missing_module" : /syntax/i.test(detail) ? "syntax" : /export/i.test(detail) ? "export" : "unclassified";
      return {moduleLoad:{loaded:reason !== "unclassified" && /module|import|export/i.test(detail) ? false : null,module:named,errorType,reason,httpStatus:response.status}};
    }
    if (!payload?.result || !("result" in payload.result)) throw new Error("Платформа вернула некорректный ответ");
    return payload.result.result;
  }
  if (mode === "--relay-diagnose") {
    if (!/^q-[0-9a-f-]{36}$/i.test(arg || "")) throw new Error("Некорректный идентификатор тестового хода");
    let deployed;
    try {
      const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/get`, {redirect:"error",headers:{Authorization:`Bearer ${token}`}});
      if (!response.ok) throw new Error("HTTP error");
      const payload = await response.json();
      const modules = payload?.result?.canonical_modules;
      if (!modules || typeof modules !== "object" || Array.isArray(modules) || typeof modules["lib/secrets"] !== "string" || typeof modules["lib/relayCrypto"] !== "string") throw new Error("Missing modules");
      deployed = Object.fromEntries(Object.entries(modules).filter(([key,value]) => typeof value === "string" && /^[A-Za-z0-9_./-]+$/.test(key)));
    } catch (_) { throw new Error("Не удалось получить развёрнутые модули"); }
    deployed["endpoints/relayDiagnose"] = diagnosticSource;
    return call("endpoints/relayDiagnose", {turnId:arg}, deployed);
  }
  if (mode === "--smoke-start") {
    const status = await inspect({mode:"status"});
    if (!status.enabled || !status.accepting || !status.jobs) throw new Error("Очередь не включена или таблица заданий отсутствует");
    const user = await inspect({mode:"user"});
    if (!user) throw new Error("Владелец не найден в users");
    let deployed;
    try {
      const response = await fetch(`https://cloud.telegram.org/${token.split(":")[0]}/manage/get`, {redirect:"error",headers:{Authorization:`Bearer ${token}`}});
      if (!response.ok) throw new Error("Не удалось получить развёрнутые модули");
      const payload = await response.json();
      const canonical = payload?.result?.canonical_modules;
      if (!canonical || typeof canonical !== "object" || Array.isArray(canonical) || typeof canonical["endpoints/startTurn"] !== "string") throw new Error("Развёрнутый endpoint недоступен");
      deployed = Object.fromEntries(Object.entries(canonical).filter(([key,value]) => typeof value === "string" && /^[A-Za-z0-9_./-]+$/.test(key)));
    } catch (_) { throw new Error("Не удалось получить развёрнутые модули"); }
    const requestId = `rollout-smoke-${randomUUID()}`;
    try {
      const result = await call("endpoints/startTurn", {text:"Сколько будет 2 + 2? Ответь одним числом.",requestId}, deployed,
        {initData:{user,auth_date:String(Math.floor(Date.now()/1000)),chat_type:"private"}});
      if (!result || !/^q-[0-9a-f-]{36}$/i.test(result.turnId || "")) throw new Error("Ответ не подтверждает запуск очереди");
      return {turnId:result.turnId,requestId,status:result.status,jobStatus:result.jobStatus};
    } catch (e) {
      throw new Error(`${String(e?.message || "Ошибка запуска")}; requestId=${requestId}; проверьте --smoke-status ${requestId} до повтора`);
    }
  }
  throw new Error("Неизвестная команда");
}
