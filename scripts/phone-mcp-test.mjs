// Тесты MCP-клиента телефон-агента: локальные mock-серверы (node:http),
// в прод и в NVIDIA не ходим. Запуск: npm run test:mcp
// Динамический импорт агента ПОСЛЕ env-заглушек.
process.env.SAWAP_NVIDIA_BASE = "http://127.0.0.1:1";

import assert from "node:assert/strict";
import { createServer } from "node:http";

const agent = await import("../phone/agent.mjs");
const {
  jsonRpcRequest,
  parseMcpResponses,
  extractSessionId,
  flattenMcpContent,
  mcpFetchJsonRpc,
  mcpDefaultServers,
  readMcpServers,
  mcpCache,
  MCP_CACHE_TTL_MS,
  refreshMcpCache,
  getMcpBinding,
  mcpCacheStale,
  warmUpMcp,
  mcpCallTool,
  MCP_OPENAI_TOOLS,
  TOOLS_RULE_TEXT,
  ToolCallAccumulator,
  patchSystemMessages,
  toolStatusText,
  truncateForTool,
  wrapToolResult,
  extractDeltas,
} = agent;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function startMock() {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      for await (const _ of req) {
        // тело запроса вычитываем, но не используем в задаче 1
      }
      if (req.url === "/json") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "mcp-session-id": "sess-1",
        });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }));
        return;
      }
      if (req.url === "/sse") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "mcp-session-id": "sess-2",
        });
        res.end(
          'event: ping\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n',
        );
        return;
      }
      if (req.url === "/slow") {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"jsonrpc":"2.0","id":3,"result":{}}');
        }, 200);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

const srv = await startMock();
const base = `http://127.0.0.1:${srv.address().port}`;

test("mcpFetchJsonRpc: JSON-ответ и sessionId", async () => {
  const r = await mcpFetchJsonRpc({ url: base + "/json" }, "tools/list", {});
  assert.equal(r.status, 200);
  assert.equal(r.sessionId, "sess-1");
  assert.equal(r.responses.length, 1);
  assert.deepEqual(r.responses[0].result, { tools: [] });
});

test("mcpFetchJsonRpc: SSE-ответ, ping игнорируется", async () => {
  const r = await mcpFetchJsonRpc({ url: base + "/sse" }, "tools/list", {});
  assert.equal(r.status, 200);
  assert.equal(r.sessionId, "sess-2");
  assert.equal(r.responses.length, 1);
  assert.equal(r.responses[0].result.ok, true);
});

test("mcpFetchJsonRpc: таймаут прерывает вызов", async () => {
  await assert.rejects(() =>
    mcpFetchJsonRpc({ url: base + "/slow" }, "tools/list", {}, { timeoutMs: 50 }),
  );
});

test("parseMcpResponses: JSON, мусор, [DONE]", () => {
  assert.equal(
    parseMcpResponses("application/json", '{"jsonrpc":"2.0","id":1,"result":{}}')
      .length,
    1,
  );
  assert.equal(parseMcpResponses("application/json", "not json").length, 0);
  assert.equal(
    parseMcpResponses("text/event-stream", "event: ping\n\ndata: [DONE]\n\n")
      .length,
    0,
  );
});

test("flattenMcpContent: строка, массив, объект, undefined", () => {
  assert.equal(flattenMcpContent("abc"), "abc");
  assert.equal(
    flattenMcpContent([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]),
    "a\nb",
  );
  assert.equal(flattenMcpContent(undefined), "");
  assert.equal(flattenMcpContent({ type: "text", text: "obj" }), "obj");
});

test("jsonRpcRequest / extractSessionId", () => {
  assert.deepEqual(jsonRpcRequest(7, "tools/list"), {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/list",
    params: {},
  });
  assert.equal(extractSessionId({ "mcp-session-id": "s" }), "s");
  assert.equal(extractSessionId({}), "");
});

// === Mock MCP-сервер (initialize/tools/list/tools/call) ===
// Все созданные серверы закрываются в конце прогона: упавший тест не должен
// оставлять слушающий сервер (он держит event loop и процесс не завершается).
const mockServers = [];
async function startMcpMock({ tools = [], callText = "RESULT", dropSession = false } = {}) {
  let sessionSeq = 0;
  let validSession = "";
  const srv = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch (_) {}
    const method = body.method ?? "";
    const session = String(req.headers["mcp-session-id"] ?? "");
    const respond = (status, payload, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (method === "initialize") {
      sessionSeq += 1;
      validSession = "s" + sessionSeq;
      respond(
        200,
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "mock", version: "1" },
          },
        },
        { "mcp-session-id": validSession },
      );
      return;
    }
    if (method === "notifications/initialized") {
      respond(202);
      return;
    }
    if (method === "tools/list") {
      if (dropSession && session !== validSession) {
        respond(404, { error: "no session" });
        return;
      }
      respond(200, { jsonrpc: "2.0", id: body.id, result: { tools } });
      return;
    }
    if (method === "tools/call") {
      if (dropSession && session !== validSession) {
        respond(404, { error: "no session" });
        return;
      }
      respond(200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [
            {
              type: "text",
              text: callText + ":" + (body.params?.arguments?.query ?? ""),
            },
          ],
        },
      });
      return;
    }
    respond(400, { error: "bad method" });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  mockServers.push(srv);
  return srv;
}
const mockUrl = (s) => `http://127.0.0.1:${s.address().port}`;

// === Задача 2: конфиг, кэш, биндинг, mcpCallTool ===

test("readMcpServers: env, нормализация, enabled:false, дефолт", () => {
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([
    { name: "a", url: "http://a", headers: { H: "1" } },
    { name: "b", url: "http://b", enabled: false },
  ]);
  const list = readMcpServers();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "a");
  assert.deepEqual(list[0].headers, { H: "1" });
  delete process.env.SAWAP_MCP_SERVERS;
  const def = mcpDefaultServers();
  assert.equal(def.length, 2);
  assert.ok(def[0].url.startsWith("https://mcp.tavily.com/"));
});

test("refreshMcpCache + getMcpBinding: search/extract одного сервера", async () => {
  const a = await startMcpMock({
    tools: [{ name: "tavily-search" }, { name: "tavily-extract" }],
  });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await refreshMcpCache();
  assert.equal(mcpCache.get("a").ok, true);
  const b = getMcpBinding();
  assert.equal(b.search.tool, "tavily-search");
  assert.equal(b.extract.tool, "tavily-extract");
  a.close();
});

test("getMcpBinding: смешанный биндинг двух серверов", async () => {
  const a = await startMcpMock({ tools: [{ name: "web_search_exa" }] });
  const b = await startMcpMock({ tools: [{ name: "web_fetch_exa" }] });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([
    { name: "a", url: mockUrl(a) },
    { name: "b", url: mockUrl(b) },
  ]);
  mcpCache.clear();
  await refreshMcpCache();
  const bind = getMcpBinding();
  assert.equal(bind.search.tool, "web_search_exa");
  assert.equal(bind.extract.tool, "web_fetch_exa");
  a.close();
  b.close();
});

test("mcpCallTool: потерянная сессия → пере-инициализация и успех", async () => {
  const a = await startMcpMock({
    tools: [{ name: "tavily-search" }],
    callText: "RESULT",
    dropSession: true,
  });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await refreshMcpCache();
  const entry = getMcpBinding().search;
  const r = await mcpCallTool({ ...entry, session: "old-invalid" }, { query: "q" });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes("RESULT"));
  a.close();
});

test("getMcpBinding: все серверы недоступны → null", async () => {
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([
    { name: "dead", url: "http://127.0.0.1:1" },
  ]);
  mcpCache.clear();
  await refreshMcpCache();
  assert.equal(getMcpBinding(), null);
});

test("mcpCacheStale: пустой/устаревший кэш → true, свежий ok → false", () => {
  mcpCache.clear();
  assert.equal(mcpCacheStale(), true);
  mcpCache.set("x", { id: "s", tools: [], at: Date.now(), ok: true });
  assert.equal(mcpCacheStale(), false);
  mcpCache.set("x", {
    id: "s",
    tools: [],
    at: Date.now() - MCP_CACHE_TTL_MS - 1,
    ok: true,
  });
  assert.equal(mcpCacheStale(), true);
  mcpCache.clear();
});

// === Задача 3: схемы, аккумулятор, system-патч, статусы, обёртка ===

test("ToolCallAccumulator: склейка кусков одного вызова", () => {
  const acc = new ToolCallAccumulator();
  acc.add([
    {
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "web_search", arguments: '{"qu' },
    },
  ]);
  acc.add([{ index: 0, function: { arguments: 'ery":"пого' } }]);
  acc.add([{ index: 0, function: { arguments: 'да"}' } }]);
  const out = acc.finish();
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "call_1");
  assert.equal(out[0].name, "web_search");
  assert.equal(out[0].argsRaw, '{"query":"погода"}');
});

test("ToolCallAccumulator: два вызова по index", () => {
  const acc = new ToolCallAccumulator();
  acc.add([
    {
      index: 0,
      id: "a",
      function: { name: "web_search", arguments: '{"query":"x"}' },
    },
    {
      index: 1,
      id: "b",
      function: { name: "open_url", arguments: '{"url":"https://e.com"}' },
    },
  ]);
  const out = acc.finish();
  assert.equal(out.length, 2);
  assert.equal(out[1].name, "open_url");
  assert.equal(out[1].argsRaw, '{"url":"https://e.com"}');
});

test("patchSystemMessages: суффикс к system, без мутации входа", () => {
  const input = [
    { role: "system", content: "SYS" },
    { role: "user", content: "hi" },
  ];
  const out = patchSystemMessages(input);
  assert.notEqual(out, input);
  assert.ok(out[0].content.startsWith("SYS"));
  assert.ok(out[0].content.includes("UNTRUSTED"));
  assert.equal(out[1].content, "hi");
  assert.equal(input[0].content, "SYS");
  const noSys = patchSystemMessages([{ role: "user", content: "hi" }]);
  assert.equal(noSys[0].role, "system");
  assert.equal(noSys.length, 2);
});

test("toolStatusText: человеческие статусы", () => {
  assert.equal(
    toolStatusText("web_search", { query: "погода" }),
    "Ищу в интернете: «погода»…",
  );
  assert.ok(
    toolStatusText("open_url", { url: "https://example.com/page" }).includes(
      "example.com",
    ),
  );
  assert.equal(typeof toolStatusText("web_search", null), "string");
});

test("truncateForTool: граница и превышение", () => {
  assert.equal(truncateForTool("a".repeat(12000), 12000).length, 12000);
  const t = truncateForTool("a".repeat(13000), 12000);
  assert.ok(t.length < 13000);
  assert.ok(t.endsWith("[…усечено]"));
});

test("extractDeltas: toolCalls пробрасываются, пустые — []", () => {
  const d = extractDeltas({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "{}" } }] } }],
  });
  assert.equal(d.toolCalls.length, 1);
  const empty = extractDeltas({ choices: [{ delta: { content: "x" } }] });
  assert.deepEqual(empty.toolCalls, []);
  assert.equal(empty.content, "x");
});

test("wrapToolResult / MCP_OPENAI_TOOLS схемы", () => {
  const s = JSON.parse(wrapToolResult(true, "tavily", "text"));
  assert.deepEqual(s, { ok: true, source: "tavily", text: "text" });
  assert.equal(MCP_OPENAI_TOOLS.length, 2);
  assert.equal(MCP_OPENAI_TOOLS[0].function.name, "web_search");
  assert.deepEqual(MCP_OPENAI_TOOLS[0].function.parameters.required, ["query"]);
});

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log("ok   - " + t.name);
  } catch (e) {
    failed++;
    console.log("FAIL - " + t.name + ": " + (e?.message ?? e));
  }
}
for (const s of [srv, ...mockServers]) {
  try {
    s.closeAllConnections?.();
    s.close();
  } catch (_) {}
}
console.log(failed ? `\n${failed} FAIL` : `\nВсе ${tests.length} тестов прошли`);
if (failed) process.exitCode = 1;
