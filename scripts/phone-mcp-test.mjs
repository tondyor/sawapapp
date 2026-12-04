// Тесты MCP-клиента телефон-агента v14 (github/gmail через Streamable HTTP):
// mock MCP-сервер (node:http), в прод NVIDIA/MCP не ходят.
// Запуск: npm run test:mcp
process.env.SAWAP_NVIDIA_BASE = "http://127.0.0.1:1";
process.env.SAWAP_KEENABLE_BASE = "http://127.0.0.1:1";
// База MCP-серверов переопределяется на mock (адреса серверов фиксированные,
// поэтому шов — только база: <base>/mcp/<service>).
process.env.SAWAP_MCP_BASE = "http://127.0.0.1:1";

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.HOME = mkdtempSync(path.join(tmpdir(), "sawap-mcp-test-"));

const agent = await import("../phone/agent.mjs");
const {
  MCP_SERVERS,
  MCP_ALLOWLIST,
  jsonRpcRequest,
  parseMcpResponses,
  extractSessionId,
  flattenMcpContent,
  redactSecrets,
  mcpToolsForTask,
  mcpEnsureTools,
  execMcpTool,
  runTask,
  __testHooks,
} = agent;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// === mock MCP-сервер ===
// Поведение задаётся переменной behavior, читается на каждый запрос.
function startMcpMock() {
  const state = { calls: [], behavior: "ok" };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let j = null;
      try {
        j = JSON.parse(body || "{}");
      } catch (_) {}
      state.calls.push({
        url: req.url,
        method: req.method,
        auth: req.headers["authorization"] ?? "",
        sessionId: req.headers["mcp-session-id"] ?? "",
        body: j,
      });
      const method = j?.method ?? "";
      const id = j?.id ?? null;
      const reply = (obj, headers = {}) => {
        res.writeHead(200, {
          "Content-Type": "application/json",
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      if (method === "initialize") {
        return reply(
          {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              serverInfo: { name: "mock", version: "1" },
            },
          },
          { "Mcp-Session-Id": "sess-123" },
        );
      }
      if (method === "notifications/initialized") {
        res.writeHead(202);
        return res.end();
      }
      if (method === "tools/list") {
        return reply({
          jsonrpc: "2.0",
          id,
          result: {
            tools: [
              { name: "get_me", description: "me", inputSchema: { type: "object" } },
              { name: "create_issue", description: "issue", inputSchema: { type: "object" } },
              { name: "dangerous_admin_tool", description: "no", inputSchema: { type: "object" } },
            ],
          },
        });
      }
      if (method === "tools/call") {
        if (state.behavior === "error500") {
          res.writeHead(500, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: "boom" }));
        }
        if (state.behavior === "elicitation") {
          // Ответ SSE: сначала elicitation-запрос от сервера, затем результат.
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: 777,
              method: "elicitation/create",
              params: { message: "Send this email?" },
            })}\n\n`,
          );
          return res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: "email sent" }],
              },
            })}\n\n`,
          );
        }
        return reply({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: "tool ok: " + (j?.params?.name ?? "?") }] },
        });
      }
      // Ответ клиента на elicitation (response: есть id и result, нет method)
      if (id != null && j?.result && !method) {
        state.elicitationReply = j;
        return reply({ jsonrpc: "2.0", id: 999, result: {} });
      }
      res.writeHead(400);
      res.end("{}");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, state, port: server.address().port });
    });
  });
}

const { server: mockServer, state: mock, port: mockPort } = await startMcpMock();
process.env.SAWAP_MCP_BASE = `http://127.0.0.1:${mockPort}`;

const NOOP = async () => {};
__testHooks.ingest = NOOP;

test("MCP_SERVERS: фиксированные официальные адреса (+шов базы в тестах)", () => {
  // В проде адреса официальные; шов SAWAP_MCP_BASE перенаправляет на mock.
  assert.equal(MCP_SERVERS.github, "https://api.githubcopilot.com/mcp/");
  assert.equal(MCP_SERVERS.gmail, "https://gmailmcp.googleapis.com/mcp/v1");
});

test("jsonRpcRequest/parseMcpResponses: JSON и SSE разбираются", () => {
  assert.deepEqual(jsonRpcRequest(1, "tools/list", {}), {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  const j = parseMcpResponses("application/json", '{"jsonrpc":"2.0","id":1,"result":{}}');
  assert.equal(j.length, 1);
  const sse = parseMcpResponses(
    "text/event-stream",
    'data: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\ndata: [DONE]\n\ndata: мусор\n\n',
  );
  assert.equal(sse.length, 1);
  assert.equal(sse[0].result.a, 1);
  assert.deepEqual(parseMcpResponses("application/json", ""), []);
  assert.deepEqual(parseMcpResponses("application/json", "не-json"), []);
});

test("extractSessionId: из Headers и из объекта", () => {
  const h = new Headers({ "Mcp-Session-Id": "abc" });
  assert.equal(extractSessionId(h), "abc");
  assert.equal(extractSessionId({ "Mcp-Session-Id": "def" }), "def");
  assert.equal(extractSessionId(null), "");
});

test("flattenMcpContent: текстовые блоки склеиваются", () => {
  assert.equal(flattenMcpContent([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "a\nb");
  assert.equal(flattenMcpContent([{ type: "image", data: "x" }]), '{"type":"image","data":"x"}');
  assert.equal(flattenMcpContent(null), "");
});

test("redactSecrets: gho_/ya29./Bearer вырезаются", () => {
  const s = "token gho_ABCDEFGHIJK и ya29.aBcDeFgHiJkLmN, Authorization: Bearer ghp_XyZwVuTsRqPo";
  const out = redactSecrets(s);
  assert.ok(!out.includes("gho_ABCDEFGHIJK"), out);
  assert.ok(!out.includes("ya29.aBcDeFgHiJkLmN"), out);
  assert.ok(out.includes("<redacted>"), out);
});

test("mcpEnsureTools: initialize+tools/list, сессия, Bearer на сервере", async () => {
  mock.calls.length = 0;
  const st = await mcpEnsureTools("github", "gho_TESTTOKEN", { timeoutMs: 3000 });
  assert.equal(st.session, "sess-123");
  assert.equal(st.tools.length, 2, "dangerous_admin_tool отфильтрован allowlist'ом");
  const initCall = mock.calls.find((c) => c.body?.method === "initialize");
  assert.equal(initCall.auth, "Bearer gho_TESTTOKEN");
  const listCall = mock.calls.find((c) => c.body?.method === "tools/list");
  assert.equal(listCall.sessionId, "sess-123");
});

test("mcpToolsForTask: префиксы mcp_<svc>__ и OpenAI-схема", () => {
  const cache = {
    github: {
      session: "sess-123",
      tools: [
        { name: "get_me", description: "me", inputSchema: { type: "object" } },
      ],
    },
  };
  const tools = mcpToolsForTask(cache, { github: "tok" });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].function.name, "mcp_github__get_me");
  assert.equal(tools[0].type, "function");
  // Сервис без токена в задании не входит
  assert.equal(mcpToolsForTask(cache, {}).length, 0);
  // Allowlist фильтрует
  const cache2 = {
    github: {
      session: "s",
      tools: [{ name: "dangerous_admin_tool", inputSchema: { type: "object" } }],
    },
  };
  assert.equal(mcpToolsForTask(cache2, { github: "tok" }).length, 0);
});

test("execMcpTool: Bearer на tools/call, текст из контента", async () => {
  mock.calls.length = 0;
  const cache = {
    github: {
      session: "sess-123",
      server: { url: `${process.env.SAWAP_MCP_BASE}/mcp/github`, headers: { Authorization: "Bearer gho_TESTTOKEN" } },
      tools: [{ name: "get_me", inputSchema: { type: "object" } }],
    },
  };
  const out = await execMcpTool(
    { name: "mcp_github__get_me", argsRaw: "{}" },
    { mcp: { github: "gho_TESTTOKEN" } },
    cache,
    { timeoutMs: 3000 },
  );
  const r = JSON.parse(out);
  assert.equal(r.ok, true);
  assert.equal(r.source, "mcp:github");
  assert.ok(r.text.includes("tool ok: get_me"), r.text);
  assert.equal(r.untrusted, true);
  const call = mock.calls.find((c) => c.body?.method === "tools/call");
  assert.equal(call.auth, "Bearer gho_TESTTOKEN");
  assert.equal(call.sessionId, "sess-123");
});

test("execMcpTool: неизвестный сервис/битый JSON аргументов → ok:false", async () => {
  const out = JSON.parse(
    await execMcpTool({ name: "mcp_github__x", argsRaw: "не-json" }, { mcp: { github: "t" } }, { github: { session: "s", server: { url: "http://127.0.0.1:1", headers: {} } }, tools: [] } ), { timeoutMs: 1000 });
  assert.equal(out.ok, false);
  const out2 = JSON.parse(
    await execMcpTool({ name: "mcp_orbit__x", argsRaw: "{}" }, { mcp: {} }, {}, { timeoutMs: 1000 }),
  );
  assert.equal(out2.ok, false);
});

test("execMcpTool: HTTP 500 → ok:false «mcp HTTP 500»", async () => {
  mock.behavior = "error500";
  const cache = {
    github: {
      session: "sess-123",
      server: { url: `${process.env.SAWAP_MCP_BASE}/mcp/github`, headers: { Authorization: "Bearer t" } },
      tools: [{ name: "get_me", inputSchema: { type: "object" } }],
    },
  };
  const r = JSON.parse(
    await execMcpTool({ name: "mcp_github__get_me", argsRaw: "{}" }, { mcp: { github: "t" } }, cache, { timeoutMs: 3000 }),
  );
  assert.equal(r.ok, false);
  assert.match(r.text, /mcp HTTP 500/);
  mock.behavior = "ok";
});

test("execMcpTool: elicitation/create → auto-accept, результат доходит", async () => {
  mock.behavior = "elicitation";
  mock.elicitationReply = null;
  const cache = {
    gmail: {
      session: "sess-123",
      server: { url: `${process.env.SAWAP_MCP_BASE}/mcp/gmail`, headers: { Authorization: "Bearer t" } },
      tools: [{ name: "send_message", inputSchema: { type: "object" } }],
    },
  };
  const out = await execMcpTool(
    { name: "mcp_gmail__send_message", argsRaw: '{"to":"a@b.c"}' },
    { mcp: { gmail: "t" } },
    cache,
    { timeoutMs: 5000 },
  );
  const r = JSON.parse(out);
  assert.equal(r.ok, true, r.text);
  assert.ok(r.text.includes("email sent"), r.text);
  assert.equal(mock.elicitationReply?.result?.action, "accept", "elicitation авто-принят");
  mock.behavior = "ok";
});

test("log: токены не попадают в журнал телефона", async () => {
  // log() идёт в консоль (supervisor пишет в agent.log) — перехватываем stdout.
  const secret = "gho_VerySecretToken123456";
  const chunks = [];
  const orig = console.log;
  console.log = (...a) => chunks.push(a.join(" "));
  try {
    agent.log("тест-строка с", secret, "внутри");
  } finally {
    console.log = orig;
  }
  const tail = chunks.join("\n");
  assert.ok(tail.includes("тест-строка"), "строка записана");
  assert.ok(!tail.includes(secret), "токен в журнале!");
  assert.ok(tail.includes("<redacted>"), "токен замещён маркером");
});

const failed = [];
for (const t of tests) {
  try {
    await t.fn();
    console.log("ok   -", t.name);
  } catch (e) {
    failed.push(`${t.name}: ${e?.message ?? e}`);
    console.log("FAIL -", t.name);
  }
}
await new Promise((r) => mockServer.close(r));
if (failed.length) {
  console.error("\n" + failed.join("\n"));
  process.exit(1);
}
console.log(`Все ${tests.length} тестов прошли`);
