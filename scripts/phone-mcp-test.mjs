// Тесты MCP-клиента телефон-агента: локальные mock-серверы (node:http),
// в прод и в NVIDIA не ходим. Запуск: npm run test:mcp
// Динамический импорт агента ПОСЛЕ env-заглушек.
process.env.SAWAP_NVIDIA_BASE = "http://127.0.0.1:1";

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// HOME изолируем ДО импорта агента: реальный ~/.sawap/config.json на машине
// разработчика не должен ни читаться тестами, ни направлять их во внешнюю сеть.
process.env.HOME = mkdtempSync(path.join(tmpdir(), "sawap-mcp-test-"));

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
  runTask,
  controllers,
  __testHooks,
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
async function startMcpMock({
  tools = [],
  callText = "RESULT",
  dropSession = false,
  callDelayMs = 0,
  failInit = false,
  initError = false,
  listError = false,
  protocolVersion = "2025-06-18",
} = {}) {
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
    srv.requests.push({ method, headers: req.headers, body });
    const session = String(req.headers["mcp-session-id"] ?? "");
    const respond = (status, payload, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (method === "initialize") {
      if (failInit) {
        respond(500, { error: "boom" });
        return;
      }
      if (initError) {
        respond(200, {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32000, message: "nope" },
        });
        return;
      }
      sessionSeq += 1;
      validSession = "s" + sessionSeq;
      respond(
        200,
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion,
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
      if (listError) {
        respond(200, {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32000, message: "list nope" },
        });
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
      srv.toolCalls.push({
        name: body.params?.name,
        arguments: body.params?.arguments,
      });
      if (callDelayMs) await new Promise((r) => setTimeout(r, callDelayMs));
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
  srv.toolCalls = [];
  srv.requests = [];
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
  assert.deepEqual(s, { ok: true, source: "tavily", text: "text", untrusted: true });
  assert.equal(MCP_OPENAI_TOOLS.length, 2);
  assert.equal(MCP_OPENAI_TOOLS[0].function.name, "web_search");
  assert.deepEqual(MCP_OPENAI_TOOLS[0].function.parameters.required, ["query"]);
});

// === Mock NVIDIA (SSE /chat/completions) + сценарии runTask ===
async function startNvidiaMock(scenarios) {
  const requests = [];
  let call = 0;
  const srv = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    requests.push(body);
    const scenario = scenarios[Math.min(call, scenarios.length - 1)];
    call++;
    if (scenario.status) {
      res.writeHead(scenario.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad request" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const chunk of scenario.chunks) {
      res.write("data: " + JSON.stringify(chunk) + "\n\n");
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  mockServers.push(srv);
  return { srv, requests, url: `http://127.0.0.1:${srv.address().port}` };
}
const dContent = (content) => ({ choices: [{ delta: { content } }] });
const dToolStart = (index, id, name, args) => ({
  choices: [
    {
      delta: {
        tool_calls: [
          { index, id, type: "function", function: { name, arguments: args } },
        ],
      },
    },
  ],
});
const dToolArgs = (index, args) => ({
  choices: [{ delta: { tool_calls: [{ index, function: { arguments: args } }] } }],
});
const dFinish = (finish_reason) => ({ choices: [{ delta: {}, finish_reason }] });
const dUsage = (usage) => ({ choices: [], usage });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function captureIngests() {
  const ingests = [];
  __testHooks.ingest = async (t, payload) => {
    ingests.push(payload);
    return true;
  };
  return ingests;
}
const seedBinding = (mcpSrv) => {
  // Кэш и конфиг должны совпадать: getMcpBinding фильтрует по актуальному
  // конфигу (readMcpServers), поэтому env тоже указываем на mock.
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(mcpSrv) }]);
  mcpCache.clear();
  mcpCache.set("a", {
    server: { name: "a", url: mockUrl(mcpSrv) },
    id: "sess",
    tools: [{ name: "tavily-search" }],
    at: Date.now(),
    ok: true,
  });
};
const chatTask = (turnId, model = "test-model") => ({
  kind: "chat",
  turnId,
  nonce: "n1",
  model,
  messages: [{ role: "user", content: "какая погода?" }],
  ingest: "phoneIngest",
});

test("runTask: два раунда — tool_calls → поиск → финал, usage суммарный", async () => {
  const mcp = await startMcpMock({ tools: [{ name: "tavily-search" }], callText: "FOUND" });
  seedBinding(mcp);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "call_1", "web_search", '{"qu'),
        dToolArgs(0, 'ery":"пого'),
        dToolArgs(0, 'да"}'),
        dFinish("tool_calls"),
        dUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
      ],
    },
    {
      chunks: [
        dContent("Ответ: +20"),
        dFinish("stop"),
        dUsage({ prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 }),
      ],
    },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-a"));
  const done = ingests.filter((p) => p.done);
  assert.equal(done.length, 1);
  assert.equal(done[0].result.content, "Ответ: +20");
  assert.equal(done[0].result.usage.total_tokens, 42);
  assert.equal(nv.requests.length, 2);
  assert.equal(nv.requests[0].tools.length, 2);
  assert.equal(nv.requests[0].tool_choice, "auto");
  assert.equal(nv.requests[0].messages[0].role, "system");
  assert.ok(nv.requests[0].messages[0].content.includes("UNTRUSTED"));
  const assistant = nv.requests[1].messages.find(
    (m) => m.role === "assistant" && m.tool_calls,
  );
  assert.equal(assistant.tool_calls[0].function.name, "web_search");
  assert.equal(assistant.tool_calls[0].function.arguments, '{"query":"погода"}');
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.source, "a");
  assert.ok(parsed.text.includes("FOUND"));
  assert.equal(mcp.toolCalls[0].name, "tavily-search");
  assert.equal(mcp.toolCalls[0].arguments.query, "погода");
  mcp.close();
});

test("runTask: NVIDIA 400 на tools → повтор без tools, модель запомнена", async () => {
  const mcp = await startMcpMock({ tools: [{ name: "tavily-search" }] });
  seedBinding(mcp);
  const nv = await startNvidiaMock([
    { status: 400 },
    { chunks: [dContent("ok"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
    { chunks: [dContent("ok2"), dFinish("stop"), dUsage({ total_tokens: 4 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-b1", "model-no-tools"));
  assert.equal(nv.requests.length, 2);
  assert.ok(nv.requests[0].tools);
  assert.equal(nv.requests[1].tools, undefined);
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "ok");
  // повторный ход той же модели — сразу без tools
  await runTask(chatTask("t-b2", "model-no-tools"));
  assert.equal(nv.requests[2].tools, undefined);
  mcp.close();
});

test("runTask: холодный MCP → один раунд без tools, обычный ход не страдает", async () => {
  mcpCache.clear();
  const nv = await startNvidiaMock([
    { chunks: [dContent("ok"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-c"));
  assert.equal(nv.requests.length, 1);
  assert.equal(nv.requests[0].tools, undefined);
  assert.equal(nv.requests[0].messages[0].role, "user");
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "ok");
});

test("runTask: отмена во время исполнения инструмента → done-ingest не уходит", async () => {
  const mcp = await startMcpMock({
    tools: [{ name: "tavily-search" }],
    callDelayMs: 400,
  });
  seedBinding(mcp);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "c1", "web_search", '{"query":"x"}'),
        dFinish("tool_calls"),
      ],
    },
    { chunks: [dContent("never"), dFinish("stop")] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  const p = runTask(chatTask("t-cancel"));
  for (let i = 0; i < 60 && mcp.toolCalls.length === 0; i++) await sleep(50);
  controllers.get("t-cancel").abort();
  await p;
  assert.equal(ingests.filter((p) => p.done).length, 0);
  mcp.close();
});

test("runTask: битый JSON аргументов → tool-результат ok:false, ход финиширует", async () => {
  const mcp = await startMcpMock({ tools: [{ name: "tavily-search" }] });
  seedBinding(mcp);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "c1", "web_search", '{"query": broken'),
        dFinish("tool_calls"),
      ],
    },
    { chunks: [dContent("final"), dFinish("stop")] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-e"));
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  assert.equal(JSON.parse(toolMsg.content).ok, false);
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "final");
  mcp.close();
});

// === Fix-pass по финальному ревью: лимиты, финальный раунд, инвалидация
// конфига, single-flight прогрев, валидация handshake, маркер untrusted ===

test("fix: tool-результат >12000 символов урезается до 12000 + маркер", async () => {
  const mcp = await startMcpMock({
    tools: [{ name: "tavily-search" }],
    callText: "X".repeat(20000),
  });
  seedBinding(mcp);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "c1", "web_search", '{"query":"x"}'),
        dFinish("tool_calls"),
      ],
    },
    { chunks: [dContent("final"), dFinish("stop")] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  captureIngests();
  await runTask(chatTask("t-cap"));
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.ok(parsed.text.length <= 12000 + 12, "text " + parsed.text.length);
  assert.ok(parsed.text.endsWith("[…усечено]"));
  mcp.close();
});

test("fix: бюджет 40000 на ход + пятый раунд без tools с явным указанием", async () => {
  const mcp = await startMcpMock({
    tools: [{ name: "tavily-search" }],
    callText: "X".repeat(20000),
  });
  seedBinding(mcp);
  const toolRound = (id) => ({
    chunks: [
      dToolStart(0, id, "web_search", '{"query":"x"}'),
      dFinish("tool_calls"),
    ],
  });
  const nv = await startNvidiaMock([
    toolRound("c1"),
    toolRound("c2"),
    toolRound("c3"),
    toolRound("c4"),
    { chunks: [dContent("final"), dFinish("stop")] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-budget"));
  assert.equal(nv.requests.length, 5);
  // четыре tool-результата: 12000 × 3 + 4000 (остаток бюджета) + маркеры
  const texts = [1, 2, 3, 4].map((r) => {
    const m = nv.requests[r].messages.filter((x) => x.role === "tool").pop();
    return JSON.parse(m.content).text;
  });
  assert.equal(texts[0].length, 12000 + 12);
  assert.equal(texts[1].length, 12000 + 12);
  assert.equal(texts[2].length, 12000 + 12);
  assert.ok(texts[3].length <= 4000 + 12, "4th " + texts[3].length);
  // пятый раунд: без tools, с явным указанием ответить по готовым данным
  assert.equal(nv.requests[4].tools, undefined);
  assert.ok(
    nv.requests[4].messages.some(
      (m) => m.role === "user" && /tool results already received/.test(m.content),
    ),
  );
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "final");
  mcp.close();
});

test("fix: удалённый/отключённый сервер выпадает из биндинга и кэша", async () => {
  const a = await startMcpMock({ tools: [{ name: "tavily-search" }] });
  const b = await startMcpMock({ tools: [{ name: "web_fetch_exa" }] });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([
    { name: "a", url: mockUrl(a) },
    { name: "b", url: mockUrl(b) },
  ]);
  mcpCache.clear();
  await refreshMcpCache();
  assert.ok(getMcpBinding().extract);
  // удаляем b из конфига: биндинг обязан потерять extract сразу
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  assert.equal(getMcpBinding().extract, null);
  await refreshMcpCache();
  assert.equal(mcpCache.has("b"), false);
  a.close();
  b.close();
});

test("fix: warmUpMcp — single-flight, один initialize на два вызова", async () => {
  const a = await startMcpMock({ tools: [{ name: "tavily-search" }] });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  const p1 = warmUpMcp();
  const p2 = warmUpMcp();
  await Promise.all([p1, p2]);
  await sleep(300); // дожидаемся фоновых запросов (warmUpMcp — fire-and-forget)
  const inits = a.requests.filter((r) => r.method === "initialize");
  assert.equal(inits.length, 1);
  a.close();
});

test("fix: warmUpMcp — cooldown после неудачи, повтор без новых запросов", async () => {
  const a = await startMcpMock({ failInit: true });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await warmUpMcp();
  await sleep(300); // первая серия handshake завершилась неудачей
  const before = a.requests.length;
  await warmUpMcp(); // cooldown: не должен дёргать сервер снова
  await sleep(300);
  assert.equal(a.requests.length, before);
  a.close();
});

test("fix: JSON-RPC error на initialize → сервер не готов", async () => {
  const a = await startMcpMock({ initError: true });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await refreshMcpCache();
  assert.equal(mcpCache.get("a").ok, false);
  assert.equal(getMcpBinding(), null);
  a.close();
});

test("fix: JSON-RPC error на tools/list → сервер не готов", async () => {
  const a = await startMcpMock({ listError: true });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await refreshMcpCache();
  assert.equal(mcpCache.get("a").ok, false);
  a.close();
});

test("fix: согласованная версия протокола уходит заголовком на tools/call", async () => {
  const a = await startMcpMock({
    tools: [{ name: "tavily-search" }],
    protocolVersion: "2025-03-26",
  });
  process.env.SAWAP_MCP_SERVERS = JSON.stringify([{ name: "a", url: mockUrl(a) }]);
  mcpCache.clear();
  await refreshMcpCache();
  const entry = getMcpBinding().search;
  const r = await mcpCallTool(entry, { query: "q" });
  assert.equal(r.ok, true);
  const call = a.requests.find((r) => r.method === "tools/call");
  assert.equal(call.headers["mcp-protocol-version"], "2025-03-26");
  a.close();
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
