#!/usr/bin/env node
// SAWAP телефон-сервер: релей LLM-вызовов.
// Сервер Telegram присылает задание вебхуком POST /task (заголовок X-SAWAP-KEY),
// скрипт вызывает NVIDIA и транслирует SSE-стрим модели в ответе того же вебхука.
// Публичный адрес даёт cloudflared quick tunnel; адрес сам регистрируется на
// сервере через manage/run (TGCLOUD_TOKEN) в settings -> PHONE_RELAY_URL.
// Ключи лежат в ~/.sawap/config.json (chmod 600), создаётся установщиком.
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

// Модуль саморегистрации: пишется/читается в settings на сервере через manage/run.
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

async function manageRun(args) {
  const appId = String(cfg.manageToken).split(":")[0];
  const moduleName = "endpoints/phoneRegister";
  const res = await fetch(`${MANAGE_BASE}/${appId}/manage/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.manageToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      module: moduleName,
      sources: { [moduleName]: REGISTER_MODULE },
      args,
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`manage/run ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

const state = { tunnelUrl: null, registering: false };

async function register(url) {
  if (state.registering) return;
  state.registering = true;
  try {
    await manageRun({ url });
    log("REGISTERED:", url);
  } catch (e) {
    log("register error:", String(e?.message ?? e).slice(0, 200));
    // повтор через 15 с, пока не зарегистрируется
    setTimeout(() => {
      state.registering = false;
      if (state.tunnelUrl) register(state.tunnelUrl).catch(() => {});
    }, 15000);
    return;
  } finally {
    // при успехе снимаем флаг; при неудаче он снимется в повторе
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

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, tunnel: state.tunnelUrl }));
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
    const path = String(task?.path ?? "/chat/completions");
    const body = task?.body;
    const isModels = path === "/models";
    if (!isModels && (!body || !Array.isArray(body.messages))) {
      res.writeHead(400);
      res.end("no messages");
      return;
    }
    const ac = new AbortController();
    let closed = false;
    res.on("close", () => {
      closed = true;
      ac.abort(); // сервер оборвал соединение — гасим и вызов NVIDIA
    });
    let up;
    try {
      up = isModels
        ? await fetch(`${NVIDIA_BASE}/models`, {
            method: "GET",
            headers: { Authorization: `Bearer ${cfg.nvidiaKey}` },
            signal: ac.signal,
          })
        : await fetch(`${NVIDIA_BASE}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cfg.nvidiaKey}`,
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify({
              ...body,
              stream: true,
              stream_options: { include_usage: true },
            }),
            signal: ac.signal,
          });
    } catch (e) {
      if (closed) return;
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }));
      return;
    }
    if (!up.ok) {
      const errText = await up.text().catch(() => "");
      if (closed) return;
      res.writeHead(up.status, { "Content-Type": "application/json" });
      res.end(errText);
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const reader = up.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done || closed) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (e) {
    log("task handler error:", String(e?.message ?? e).slice(0, 200));
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }));
    } else {
      try { res.end(); } catch (_) {}
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  log("agent listening on 127.0.0.1:" + PORT);
  startTunnel();
});

// Пульс: сервер видит, что телефон жив (RELAY_LAST_SEEN в settings).
setInterval(() => {
  manageRun({ heartbeat: true }).catch((e) =>
    log("heartbeat error:", String(e?.message ?? e).slice(0, 120)),
  );
}, 60000).unref();

process.on("uncaughtException", (e) =>
  log("uncaughtException:", String(e?.stack ?? e).slice(0, 400)),
);
process.on("unhandledRejection", (e) =>
  log("unhandledRejection:", String(e?.stack ?? e).slice(0, 400)),
);
