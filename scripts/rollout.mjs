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
    return { activeTurns:counts(turns), jobs:jobs === null ? null : counts(jobs), enabled:s.JOB_QUEUE_ENABLED === '1', accepting:s.JOB_QUEUE_ACCEPTING === '1', announcedVersion:version(s.PHONE_AGENT_VERSION), runningVersion:version(state.agentVersion), heartbeatAgeSeconds:age(s.RELAY_LAST_SEEN), stateAgeSeconds:age(s.PHONE_STATE_AT), capacityAgeSeconds:age(s.PHONE_CAPACITY_AT), freeSlots:number(cap.freeSlots), freeMiB:number(cap.freeMiB), totalMiB:number(cap.totalMiB), cpuCount:number(cap.cpuCount), load1:number(cap.load1), occupied:number(cap.occupied), ready, zero, tunnelOk:s.PHONE_TUNNEL_OK == null ? null : s.PHONE_TUNNEL_OK === '1', underSupervisor:boolean(state.underSupervisor), runShHasWakeLock:boolean(state.guards?.runShHasWakeLock), hasRelayUrl:!!s.PHONE_RELAY_URL };
  }
  if (input.mode === "smoke") {
    if (!hasJobs) return null;
    const rows = await all("SELECT j.status AS job_status,j.answer_text,j.conversation_id,j.request_id,j.turn_id,j.request_snapshot,j.job_id,j.attempt_id,j.event_seq,j.created_at,j.error,j.answer_message_id,t.status AS turn_status FROM jobs j JOIN conversations c ON c.id=j.conversation_id AND c.tg_id=j.tg_id AND c.creation_request_id=j.request_id LEFT JOIN turns t ON t.turn_id=j.turn_id AND t.tg_id=j.tg_id AND t.conversation_id=j.conversation_id WHERE j.tg_id=1707415385 AND (j.turn_id=:identity OR j.request_id=:identity) AND j.request_id LIKE 'rollout-smoke-%'", {":identity":input.identity});
    if (rows.length !== 1) return null;
    const r = rows[0];
    let snapshot; try { snapshot = JSON.parse(r.request_snapshot); } catch (_) { return null; }
    if (!/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.request_id) || snapshot?.request?.text !== "Сколько будет 2 + 2? Ответь одним числом.") return null;
    const m = await all("SELECT role,count(*) AS n FROM messages WHERE tg_id=1707415385 AND conversation_id=:id GROUP BY role", {":id":r.conversation_id});
    const finalRows = await all("SELECT count(*) AS n FROM messages WHERE tg_id=1707415385 AND conversation_id=:id AND id=:messageId AND job_id=:jobId AND role='assistant' AND content=:answer", {":id":r.conversation_id, ":messageId":r.answer_message_id, ":jobId":r.job_id, ":answer":r.answer_text});
    const created = Number(r.created_at);
    const validStatus = x => ["planning","generating","preparing","queued","dispatching","running","waiting_question","result_ready","finalizing","done","error","stopped"].includes(x) ? x : null;
    return {turnId:r.turn_id,requestId:r.request_id,jobStatus:validStatus(r.job_status),turnStatus:validStatus(r.turn_status),hasAttemptId:typeof r.attempt_id === 'string' && r.attempt_id.length > 0,eventSeq:r.event_seq != null && Number.isSafeInteger(Number(r.event_seq)) && Number(r.event_seq) >= 0 ? Number(r.event_seq) : null,ageSeconds:Number.isFinite(created) && created > 0 ? Math.max(0,Math.floor((Date.now()-created)/1000)) : null,hasError:r.error != null && String(r.error).length > 0,finalMessageMatches:r.answer_message_id == null || r.answer_text == null ? null : Number(finalRows[0]?.n) === 1,answer:r.answer_text, messages:{user:Number(m.find(x=>x.role==='user')?.n || 0),assistant:Number(m.find(x=>x.role==='assistant')?.n || 0)}};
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
  if (mode === "--smoke-status") {
    if (!/^q-[0-9a-f-]{36}$/i.test(arg || "") && !/^rollout-smoke-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(arg || "")) throw new Error("Некорректный идентификатор тестового хода");
    const result = await inspect({mode:"smoke",identity:arg});
    if (!result) throw new Error("Тестовый ход не найден");
    return result;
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
