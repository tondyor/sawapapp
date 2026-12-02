#!/usr/bin/env node
// SAWAP телефон-сервер: ЕДИНСТВЕННЫЙ исполнитель вызовов к нейросетям.
// Сервер Telegram присылает задание вебхуком POST /task (X-SAWAP-KEY) и
// мгновенно получает «принято». Телефон стримит NVIDIA и В РЕАЛЬНОМ ВРЕМЕНИ
// отдаёт токены обратно короткими колбэками manage/run (phoneIngest) — они
// пишутся в память и черновики Telegram. Финал шага — phoneAdvance (полный
// набор модулей из sources.json), он продвигает ход и возвращает следующее
// задание — телефон выполняет его сам. Изолят нигде не ждёт модель.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const HOME = process.env.HOME || "/data/data/com.termux/files/home";
const CFG_PATH = `${HOME}/.sawap/config.json`;
const NVIDIA_BASE = "https://integrate.api.nvidia.com/v1";
const MANAGE_BASE = "https://cloud.telegram.org";

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

let cfg;
try {
  cfg = JSON.parse(readFileSync(CFG_PATH, "utf8"));
} catch (e) {
  log("FATAL: нет конфига", CFG_PATH, String(e?.message ?? e));
  process.exit(1);
}
for (const k of ["manageToken", "key", "nvidiaKey"]) {
  if (!cfg[k] || typeof cfg[k] !== "string") {
    log(`FATAL: в конфиге нет ${k}`);
    process.exit(1);
  }
}
const PORT = Number(cfg.port) || 8787;
// Версия видна в /health и в первых строках ~/.sawap/agent.log:
// установщик по ней проверяет, что работает именно новый файл.
const AGENT_VERSION = "sawap-agent-v3";
log("СТАРТ", AGENT_VERSION);

// Модуль саморегистрации (manage/run): адрес телефона в settings.
const REGISTER_MODULE = [
  'import { db } from "sdk";',
  'import { table, text, integer, sql } from "sdk/db";',
  'const settings = table("settings", {',
  '  key: text("key").primaryKey(),',
  '  value: text("value").notNull(),',
  '  updatedAt: integer("updated_at", { mode: "timestamp" }).default(sql`(unixepoch())`),',
  "});",
  "export default async function (input) {",
  "  const now = new Date();",
  "  if (input && input.url) {",
  '    const url = String(input.url);',
  '    await db.insert(settings).values({ key: "PHONE_RELAY_URL", value: url })',
  '      .onConflictDoUpdate({ target: settings.key, set: { value: url, updatedAt: now } }).run();',
  "  }",
  '  const seen = String(Date.now());',
  '  await db.insert(settings).values({ key: "RELAY_LAST_SEEN", value: seen })',
  '    .onConflictDoUpdate({ target: settings.key, set: { value: seen, updatedAt: now } }).run();',
  "  return { ok: true };",
  "}",
].join("\n");

// Приёмник токенов (manage/run, самодостаточный ~2 КБ): память + трасса +
// черновики Telegram в реальном времени.
const INGEST_MODULE = [
  'import { db, api } from "sdk";',
  'import { eq } from "sdk/db";',
  'import { table, text, integer, json } from "sdk/db";',
  'const turns = table("turns", {',
  '  turnId: text("turn_id").primaryKey(),',
  '  conversationId: integer("conversation_id"),',
  '  tgId: integer("tg_id"),',
  '  status: text("status"),',
  '  stepText: text("step_text"),',
  '  answerText: text("answer_text"),',
  '  llmCtx: json("llm_ctx"),',
  '  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),',
  "});",
  'const turnEvents = table("turn_events", {',
  '  id: integer("id").primaryKey({ autoIncrement: true }),',
  '  turnId: text("turn_id"),',
  '  conversationId: integer("conversation_id"),',
  '  tgId: integer("tg_id"),',
  '  type: text("type"),',
  '  payload: json("payload"),',
  '  createdAt: integer("created_at", { mode: "timestamp_ms" }),',
  "});",
  'const conversations = table("conversations", {',
  '  id: integer("id").primaryKey(),',
  '  checkpoint: text("checkpoint"),',
  "});",
  "function draftIdFor(turnId) {",
  "  let h = 7; const s = String(turnId ?? \"x\");",
  "  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;",
  "  return (h % 1e9) + 1;",
  "}",
  "export default async function (input) {",
  "  if (!input.turnId && input.kind === \"checkpoint\" && input.done) {",
  "    const content = String(input.result?.content ?? \"\").trim();",
  "    if (content && input.convId) await db.update(conversations).set({ checkpoint: content }).where(eq(conversations.id, Number(input.convId))).run();",
  "    return { ok: true, checkpoint: true };",
  "  }",
  "  const t = await db.select().from(turns).where(eq(turns.turnId, String(input.turnId))).get();",
  '  if (!t) return { skip: "no_turn" };',
  '  if (t.status === "stopped") return { skip: "stopped" };',
  "  if (input.done) {",
  "    const c0 = t.llmCtx ?? {};",
  "    if (input.kind && c0.kind && String(c0.kind) !== String(input.kind)) return { skip: \"kind\" };",
  "    const c1 = { ...c0, stage: \"result_ready\", result: input.result ?? null, resultError: input.error ?? null };",
  "    await db.update(turns).set({ llmCtx: c1, updatedAt: new Date() }).where(eq(turns.turnId, t.turnId)).run();",
  "    return { ok: true, stored: true };",
  "  }",
  "  const ctxN = t.llmCtx ? t.llmCtx.nonce : null;",
  "  if (input.nonce && ctxN && String(ctxN) !== String(input.nonce)) return { skip: \"nonce\" };",
  "  const now = new Date();",
  "  const fresh = Boolean(input.nonce && ctxN && String(t.llmCtx?.streamed ?? \"\") !== String(input.nonce));",
  "  const patch = { updatedAt: now };",
  "  if (fresh) {",
  "    patch.llmCtx = { ...(t.llmCtx ?? {}), streamed: input.nonce };",
  "    patch.stepText = \"\";",
  "    if (input.ingest === \"synth\") patch.answerText = \"\";",
  "  }",
  "  const ev = (type, payload) => db.insert(turnEvents).values({ turnId: t.turnId, conversationId: t.conversationId, tgId: t.tgId, type, ...(payload ? { payload } : {}) }).run();",
  "  let draftText = null; let thinking = null;",
  "  if (input.reasoning) {",
  '    patch.stepText = (fresh ? "" : (t.stepText ?? "")) + input.reasoning;',
  '    await ev("reasoning", { text: input.reasoning });',
  '    if (input.ingest === "synth" && !(patch.answerText ?? t.answerText ?? "").length) thinking = patch.stepText;',
  '    if (input.ingest === "step" && !(patch.stepText ?? "").length) thinking = input.reasoning;',
  "  }",
  "  if (input.content) {",
  '    if (input.ingest === "synth") { patch.answerText = (fresh ? "" : (t.answerText ?? "")) + input.content; draftText = patch.answerText; }',
  '    else { patch.stepText = (patch.stepText ?? (t.stepText ?? "")) + input.content; }',
  '    await ev("content", { text: input.content });',
  "  }",
  "  await db.update(turns).set(patch).where(eq(turns.turnId, t.turnId)).run();",
  "  try {",
  "    const draftId = draftIdFor(t.turnId);",
  "    if (draftText != null) {",
  "      try { await api.sendRichMessageDraft({ chat_id: t.tgId, draft_id: draftId, rich_message: { markdown: String(draftText).slice(0, 32000) }, can_stop: true }); }",
  "      catch (_) { await api.sendMessageDraft({ chat_id: t.tgId, draft_id: draftId, text: String(draftText).slice(0, 4095), can_stop: true }); }",
  "    } else if (thinking != null) {",
  '      const html = thinking ? ("<tg-thinking>" + String(thinking).slice(0, 30000).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</tg-thinking>") : "<tg-thinking>Thinking...</tg-thinking>";',
  "      try { await api.sendRichMessageDraft({ chat_id: t.tgId, draft_id: draftId, rich_message: { html }, can_stop: true }); }",
  "      catch (_) { await api.sendMessageDraft({ chat_id: t.tgId, draft_id: draftId, text: \"\", can_stop: true }); }",
  "    }",
  "  } catch (_) {}",
  "  return { ok: true };",
  "}",
].join("\n");

async function manageRun(moduleName, moduleSrc, args) {
  const appId = String(cfg.manageToken).split(":")[0];
  const res = await fetch(`${MANAGE_BASE}/${appId}/manage/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.manageToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ module: moduleName, sources: { [moduleName]: moduleSrc }, args }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`manage/run ${res.status}: ${text.slice(0, 200)}`);
  const j = JSON.parse(text);
  return j?.result?.result;
}

const state = { tunnelUrl: null, registering: false };

async function register(url) {
  if (state.registering) return;
  state.registering = true;
  try {
    await manageRun("endpoints/phoneRegister", REGISTER_MODULE, { url });
    log("REGISTERED:", url);
  } catch (e) {
    log("register error:", String(e?.message ?? e).slice(0, 200));
    setTimeout(() => {
      state.registering = false;
      if (state.tunnelUrl) register(state.tunnelUrl).catch(() => {});
    }, 15000);
    return;
  } finally {
    if (state.registering) state.registering = false;
  }
}

function startTunnel() {
  const cf = spawn(
    "cloudflared",
    ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${PORT}`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const scan = (d) => {
    const s = String(d);
    const m = s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m && m[0] !== state.tunnelUrl) {
      state.tunnelUrl = m[0];
      log("TUNNEL:", m[0]);
      register(m[0]).catch(() => {});
    }
  };
  cf.stdout.on("data", scan);
  cf.stderr.on("data", scan);
  cf.on("exit", (code) => {
    log("cloudflared exited:", code, "— перезапуск через 5 с");
    state.tunnelUrl = null;
    setTimeout(startTunnel, 5000);
  });
  cf.on("error", (e) => {
    log("cloudflared spawn error:", String(e?.message ?? e));
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024 * 1024) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// === Выполнение задания: стрим NVIDIA + реальный токен-поток в Telegram ===
const controllers = new Map(); // turnId -> AbortController (последнее задание)

function buildNvidiaBody(task) {
  const opts = task.opts ?? {};
  const body = {
    model: task.model,
    messages: task.messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? 8192,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (typeof opts.reasoningEffort === "string") body.reasoning_effort = opts.reasoningEffort;
  else if (opts.thinking === true) body.chat_template_kwargs = { thinking: true };
  if (opts.tools && opts.tools.length) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  return body;
}

async function ingest(task, { content, reasoning, done, result, error }) {
  if (task.ingest === "none" && !done) return;
  if (!done && !content && !reasoning) return;
  try {
    await manageRun(
      "endpoints/phoneIngest",
      INGEST_MODULE,
      {
        turnId: task.turnId,
        nonce: task.nonce,
        ingest: task.ingest,
        kind: task.kind,
        content: content || "",
        reasoning: reasoning || "",
        ...(done ? { done: true, result: result ?? null, error: error ?? null } : {}),
      },
    );
  } catch (e) {
    log("ingest error:", String(e?.message ?? e).slice(0, 150));
  }
}

async function runTask(task) {
  const body = buildNvidiaBody(task);
  const ac = new AbortController();
  controllers.set(task.turnId, ac);
  const t0 = Date.now();
  let content = "";
  let reasoning = "";
  let pendContent = "";
  let pendReasoning = "";
  const toolAcc = new Map();
  let usage = null;
  let finish = null;
  let model = null;
  let cancelled = false;
  ac.signal.addEventListener("abort", () => {
    cancelled = true;
  });
  let lastFlush = Date.now();
  const flush = async (force = false) => {
    if (
      !force &&
      pendContent.length < 120 &&
      pendReasoning.length < 200 &&
      Date.now() - lastFlush < 1000
    )
      return;
    const c = pendContent;
    const r = pendReasoning;
    pendContent = "";
    pendReasoning = "";
    lastFlush = Date.now();
    await ingest(task, { content: c, reasoning: r });
  };
  try {
    const up = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.nvidiaKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!up.ok || !up.body) {
      const errText = await up.text().catch(() => "");
      log("task", task.kind, "nvidia error", up.status, errText.slice(0, 150));
      await ingest(task, { done: true, result: null, error: `NVIDIA API ${up.status}: ${errText.slice(0, 200)}` });
      return;
    }
    const reader = up.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (cancelled) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let j;
        try {
          j = JSON.parse(payload);
        } catch (_) {
          continue;
        }
        if (j?.usage) usage = j.usage;
        if (j?.model && !model) model = j.model;
        const ch = j?.choices?.[0];
        if (!ch) continue;
        const d = ch.delta ?? {};
        if (typeof d.reasoning_content === "string" && d.reasoning_content) {
          reasoning += d.reasoning_content;
          pendReasoning += d.reasoning_content;
        }
        if (typeof d.content === "string" && d.content) {
          content += d.content;
          pendContent += d.content;
        }
        if (Array.isArray(d.tool_calls)) {
          for (const tc of d.tool_calls) {
            const i = tc.index ?? 0;
            const prev = toolAcc.get(i) ?? {
              id: tc.id ?? null,
              type: "function",
              function: { name: "", arguments: "" },
            };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.function.name = tc.function.name;
            if (tc.function?.arguments) prev.function.arguments += tc.function.arguments;
            toolAcc.set(i, prev);
          }
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
      if (
        pendContent.length >= 120 ||
        pendReasoning.length >= 200 ||
        Date.now() - lastFlush >= 1000
      ) {
        await flush();
      }
    }
    await flush(true);
    log(
      "task", task.kind, "stream done:",
      `${Date.now() - t0}ms, content ${content.length}, reasoning ${reasoning.length}, finish ${finish}`,
    );
    const result = {
      content,
      reasoning,
      toolCalls: toolAcc.size ? [...toolAcc.values()] : null,
      usage,
      model: model ? String(model).replace(/^private\//, "") : null,
      finish: finish ?? null,
    };
    if (cancelled) {
      // Ход остановлен пользователем: сервер уже всё закрыл.
      log("task", task.kind, "cancelled — результат не сохраняется");
      return;
    }
    // Финал: результат складывается в ход коротким колбэком; продвижение
    // делает сервер при следующем опросе клиента (phoneAdvance не нужен).
    await ingest(task, { done: true, result, error: null });
  } catch (e) {
    if (cancelled) {
      log("task", task.kind, "cancelled");
      return;
    }
    log("task error:", String(e?.message ?? e).slice(0, 200));
    await ingest(task, { done: true, result: null, error: String(e?.message ?? e).slice(0, 300) });
  } finally {
    if (controllers.get(task.turnId) === ac) controllers.delete(task.turnId);
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, v: AGENT_VERSION, tunnel: state.tunnelUrl }));
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/cancel")) {
      const gotKey =
        String(req.headers["x-sawap-key"] ?? "") ||
        String(req.headers["x-swap-key"] ?? "");
      if (gotKey !== cfg.key) {
        res.writeHead(401);
        res.end("unauthorized");
        return;
      }
      let task;
      try {
        task = JSON.parse((await readBody(req)).toString("utf8"));
      } catch (_) {
        res.writeHead(400);
        res.end();
        return;
      }
      const ac = controllers.get(String(task?.turnId ?? ""));
      if (ac) ac.abort();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    if (req.method !== "POST" || !req.url.startsWith("/task")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const gotKey =
      String(req.headers["x-sawap-key"] ?? "") ||
      String(req.headers["x-swap-key"] ?? "");
    if (gotKey !== cfg.key) {
      log("task: 401 (неверный ключ)");
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    let task;
    try {
      task = JSON.parse((await readBody(req)).toString("utf8"));
    } catch (_) {
      res.writeHead(400);
      res.end("bad json");
      return;
    }
    if (task?.path === "/models") {
      // Служебный список моделей — синхронный ответ через телефон.
      const ac = new AbortController();
      res.on("close", () => ac.abort());
      try {
        const up = await fetch(`${NVIDIA_BASE}/models`, {
          method: "GET",
          headers: { Authorization: `Bearer ${cfg.nvidiaKey}` },
          signal: ac.signal,
        });
        const text = await up.text();
        res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") ?? "application/json" });
        res.end(text);
      } catch (e) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(e?.message ?? e).slice(0, 200) }));
      }
      return;
    }
    if (task?.type !== "llm" || !Array.isArray(task.messages)) {
      res.writeHead(400);
      res.end("bad task");
      return;
    }
    // Мгновенное подтверждение: изолят не ждёт ни миллисекунды стрима.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true,"accepted":true}');
    log(
      "task accepted:",
      task.kind,
      "turn", task.turnId,
      "nonce", task.nonce,
      "messages", task.messages.length,
    );
    runTask(task).catch((e) => log("runTask error:", String(e?.message ?? e).slice(0, 200)));
  } catch (e) {
    log("handler error:", String(e?.message ?? e).slice(0, 200));
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }));
    } else {
      try { res.end(); } catch (_) {}
    }
  }
});

server.on("error", (e) => {
  log("FATAL: сервер не смог занять порт", PORT, "—", String(e?.message ?? e));
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  log("agent listening on 127.0.0.1:" + PORT);
  startTunnel();
});

setInterval(() => {
  manageRun("endpoints/phoneRegister", REGISTER_MODULE, { heartbeat: true }).catch((e) =>
    log("heartbeat error:", String(e?.message ?? e).slice(0, 120)),
  );
}, 60000).unref();

process.on("uncaughtException", (e) =>
  log("uncaughtException:", String(e?.stack ?? e).slice(0, 400)),
);
process.on("unhandledRejection", (e) =>
  log("unhandledRejection:", String(e?.stack ?? e).slice(0, 400)),
);
