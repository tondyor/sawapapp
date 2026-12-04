// Тесты инструментов телефон-агента (web_search/open_url через keenable):
// локальные mock-серверы (node:http), в прод, NVIDIA и keenable не ходим.
// Запуск: npm run test:tools
// Динамический импорт агента ПОСЛЕ env-заглушек.
process.env.SAWAP_NVIDIA_BASE = "http://127.0.0.1:1";
// Страховка: если тест забудет setKeenableBase, запрос уйдёт в мёртвый адрес,
// а не в реальный api.keenable.ai.
process.env.SAWAP_KEENABLE_BASE = "http://127.0.0.1:1";

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// HOME изолируем ДО импорта агента: реальный ~/.sawap/config.json на машине
// разработчика не должен читаться тестами.
process.env.HOME = mkdtempSync(path.join(tmpdir(), "sawap-tools-test-"));

const agent = await import("../phone/agent.mjs");
const {
  OPENAI_TOOLS,
  TOOLS_RULE_TEXT,
  ToolCallAccumulator,
  patchSystemMessages,
  toolStatusText,
  truncateForTool,
  wrapToolResult,
  extractDeltas,
  timeoutSignal,
  keenableSearch,
  keenableFetch,
  runTask,
  controllers,
  __testHooks,
} = agent;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// === Mock keenable (search/public, fetch/public) ===
// Серверы закрываются централизованно в конце, чтобы процесс завершался.
const mockServers = [];

async function startKeenableMock({
  searchStatus = 0,
  fetchStatus = 0,
  searchDelayMs = 0,
  fetchDelayMs = 0,
  searchResults = [
    {
      title: "Result One",
      url: "https://a.example/1",
      snippet: "snippet one",
      published_at: "2026-12-01T00:00:00Z",
    },
    {
      title: "Result Two",
      url: "https://b.example/2",
      snippet: "snippet two",
    },
  ],
  searchRaw = "",
  fetchRaw = "",
  fetchTitle = "",
  fetchContent = "page content",
  fetchTruncated = false,
} = {}) {
  const srv = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch (_) {}
    const u = new URL(req.url, "http://mock");
    srv.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const respond = (status, payload) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (req.method === "POST" && u.pathname === "/v1/search/public") {
      if (searchDelayMs) await new Promise((r) => setTimeout(r, searchDelayMs));
      if (searchRaw) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(searchRaw);
        return;
      }
      if (searchStatus) {
        respond(searchStatus, { error: "boom" });
        return;
      }
      respond(200, { query: body.query, mode: "pro", results: searchResults });
      return;
    }
    if (req.method === "GET" && u.pathname === "/v1/fetch/public") {
      if (fetchDelayMs) await new Promise((r) => setTimeout(r, fetchDelayMs));
      if (fetchRaw) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(fetchRaw);
        return;
      }
      if (fetchStatus) {
        respond(fetchStatus, { error: "boom" });
        return;
      }
      respond(200, {
        url: u.searchParams.get("url") ?? "",
        title: fetchTitle,
        content: fetchContent,
        description: "",
        truncated: fetchTruncated,
        total_chars: fetchContent.length,
      });
      return;
    }
    respond(404, { error: "bad route" });
  });
  srv.requests = [];
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  mockServers.push(srv);
  return srv;
}
const mockUrl = (s) => `http://127.0.0.1:${s.address().port}`;
const setKeenableBase = (srv) => {
  process.env.SAWAP_KEENABLE_BASE = mockUrl(srv);
};

// === Unit: схемы, обёртки, аккумуляторы ===

test("OPENAI_TOOLS: ровно два инструмента, имена и required как в v11", () => {
  assert.equal(OPENAI_TOOLS.length, 2);
  assert.equal(OPENAI_TOOLS[0].type, "function");
  assert.equal(OPENAI_TOOLS[0].function.name, "web_search");
  assert.deepEqual(OPENAI_TOOLS[0].function.parameters.required, ["query"]);
  assert.equal(OPENAI_TOOLS[1].function.name, "open_url");
  assert.deepEqual(OPENAI_TOOLS[1].function.parameters.required, ["url"]);
});

test("wrapToolResult: untrusted-маркер в каждом результате", () => {
  assert.deepEqual(JSON.parse(wrapToolResult(true, "keenable", "t")), {
    ok: true,
    source: "keenable",
    text: "t",
    untrusted: true,
  });
  assert.equal(JSON.parse(wrapToolResult(false, "keenable", "e")).untrusted, true);
});

test("TOOLS_RULE_TEXT: nudge + анти-инъекция", () => {
  assert.ok(TOOLS_RULE_TEXT.includes("web_search"));
  assert.ok(TOOLS_RULE_TEXT.includes("UNTRUSTED"));
});

test("ToolCallAccumulator: склейка кусков arguments по index", () => {
  const acc = new ToolCallAccumulator();
  acc.add([
    { index: 0, id: "call_1", type: "function", function: { name: "web_search", arguments: '{"qu' } },
  ]);
  acc.add([{ index: 0, function: { arguments: 'ery":"зап' } }]);
  acc.add([{ index: 0, function: { arguments: 'рос"}' } }]);
  const out = acc.finish();
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "call_1");
  assert.equal(out[0].name, "web_search");
  assert.equal(out[0].argsRaw, '{"query":"запрос"}');
});

test("ToolCallAccumulator: два вызова по разным index", () => {
  const acc = new ToolCallAccumulator();
  acc.add([
    { index: 0, id: "a", function: { name: "web_search", arguments: '{"query":"x"}' } },
    { index: 1, id: "b", function: { name: "open_url", arguments: '{"url":"https://e.com"}' } },
  ]);
  const out = acc.finish();
  assert.equal(out.length, 2);
  assert.equal(out[1].name, "open_url");
  assert.equal(out[1].argsRaw, '{"url":"https://e.com"}');
});

test("patchSystemMessages: суффикс к system, копия без мутации, prepend без system", () => {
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
  assert.ok(toolStatusText("web_search", { query: "погода" }).includes("погода"));
  assert.ok(toolStatusText("open_url", { url: "https://example.com/page" }).includes("example.com"));
  assert.equal(typeof toolStatusText("web_search", null), "string");
});

test("truncateForTool: урезка с маркером", () => {
  assert.equal(truncateForTool("a".repeat(12000), 12000).length, 12000);
  const t = truncateForTool("a".repeat(13000), 12000);
  assert.ok(t.length < 13000);
  assert.ok(t.endsWith("[…усечено]"));
});

test("extractDeltas: toolCalls аккумулируются, остальное — []", () => {
  const d = extractDeltas({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "{}" } }] } }],
  });
  assert.equal(d.toolCalls.length, 1);
  const empty = extractDeltas({ choices: [{ delta: { content: "x" } }] });
  assert.deepEqual(empty.toolCalls, []);
  assert.equal(empty.content, "x");
});

test("timeoutSignal: таймаут абортит, clear снимает", async () => {
  const ts = timeoutSignal(undefined, 30);
  const p = new Promise((resolve) => ts.signal.addEventListener("abort", () => resolve(true)));
  assert.equal(await p, true);
  const ts2 = timeoutSignal(undefined, 10000);
  ts2.clear();
  assert.equal(ts2.signal.aborted, false);
});

// === Unit: keenableSearch / keenableFetch ===

test("keenableSearch: POST на /v1/search/public, заголовок X-Keenable-Title, нормализованный список", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const r = await keenableSearch("запрос", 3);
  assert.equal(r.ok, true);
  assert.ok(r.text.includes("1. Result One — https://a.example/1 — snippet one"), r.text);
  assert.ok(r.text.includes("Result Two"));
  assert.ok(r.text.includes("2026-12-01"));
  const call = k.requests.find((x) => x.method === "POST");
  assert.equal(call.headers["x-keenable-title"], "Qwen-MM-Plugins");
  assert.equal(call.body.query, "запрос");
  assert.equal(call.body.max_results, 3);
  k.close();
});

test("keenableSearch: max_results зажимается в 1..10", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  await keenableSearch("q", 99);
  const big = k.requests.find((x) => x.method === "POST");
  assert.equal(big.body.max_results, 10);
  await keenableSearch("q", 0);
  const zero = k.requests.filter((x) => x.method === "POST").pop();
  assert.equal(zero.body.max_results, 1);
  k.close();
});

test("keenableSearch: HTTP 500 → ok:false", async () => {
  const k = await startKeenableMock({ searchStatus: 500 });
  setKeenableBase(k);
  const r = await keenableSearch("q", 5);
  assert.equal(r.ok, false);
  assert.ok(r.text.includes("500"));
  k.close();
});

test("keenableSearch: пустые results → ok:true, честный текст «ничего не найдено»", async () => {
  const k = await startKeenableMock({ searchResults: [] });
  setKeenableBase(k);
  const r = await keenableSearch("q", 5);
  assert.equal(r.ok, true);
  assert.ok(/no search results/i.test(r.text));
  k.close();
});

test("keenableSearch: таймаут → ok:false (не бросает)", async () => {
  const k = await startKeenableMock({ searchDelayMs: 400 });
  setKeenableBase(k);
  const r = await keenableSearch("q", 5, { timeoutMs: 60 });
  assert.equal(r.ok, false);
  k.close();
});

test("keenableSearch: HTTP 200 не-JSON (captive portal) → ok:false invalid JSON", async () => {
  const k = await startKeenableMock({ searchRaw: "<html>portal</html>" });
  setKeenableBase(k);
  const r = await keenableSearch("q", 5);
  assert.equal(r.ok, false);
  assert.ok(/invalid JSON/i.test(r.text), r.text);
  k.close();
});

test("keenableFetch: HTTP 200 не-JSON → ok:false invalid JSON", async () => {
  const k = await startKeenableMock({ fetchRaw: "<html>portal</html>" });
  setKeenableBase(k);
  const r = await keenableFetch("https://example.com/");
  assert.equal(r.ok, false);
  assert.ok(/invalid JSON/i.test(r.text), r.text);
  k.close();
});

test("keenableSearch: пустой/пробельный query → ok:false без сетевого запроса", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const r1 = await keenableSearch("", 5);
  const r2 = await keenableSearch("   ", 5);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(k.requests.length, 0);
  k.close();
});

test("keenableSearch/keenableFetch: сбои пишутся в лог агента", async () => {
  const k = await startKeenableMock({ searchStatus: 500, fetchStatus: 500 });
  setKeenableBase(k);
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.map(String).join(" "));
  try {
    await keenableSearch("q", 5);
    await keenableFetch("https://example.com/");
  } finally {
    console.log = orig;
  }
  assert.ok(lines.some((l) => l.includes("keenable search failed")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("keenable fetch failed")), lines.join("\n"));
  k.close();
});

test("keenableFetch: GET /v1/fetch/public?url=…, content и title в тексте", async () => {
  const k = await startKeenableMock({ fetchTitle: "Page Title", fetchContent: "Текст страницы." });
  setKeenableBase(k);
  const r = await keenableFetch("https://example.com/a?b=1");
  assert.equal(r.ok, true);
  assert.ok(r.text.includes("Page Title"));
  assert.ok(r.text.includes("Текст страницы."));
  const call = k.requests.find((x) => x.method === "GET");
  assert.equal(call.headers["x-keenable-title"], "Qwen-MM-Plugins");
  assert.ok(
    call.url.startsWith("/v1/fetch/public?url=" + encodeURIComponent("https://example.com/a?b=1")),
    call.url,
  );
  k.close();
});

test("keenableFetch: не-http(s) url → ok:false без запроса", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const r = await keenableFetch("file:///etc/passwd");
  assert.equal(r.ok, false);
  assert.equal(k.requests.length, 0);
  k.close();
});

test("keenableFetch: HTTP 500 → ok:false; пустой content → ok:false", async () => {
  const k1 = await startKeenableMock({ fetchStatus: 503 });
  setKeenableBase(k1);
  const r1 = await keenableFetch("https://example.com/");
  assert.equal(r1.ok, false);
  assert.ok(r1.text.includes("503"));
  k1.close();
  const k2 = await startKeenableMock({ fetchContent: "" });
  setKeenableBase(k2);
  const r2 = await keenableFetch("https://example.com/");
  assert.equal(r2.ok, false);
  k2.close();
});

test("keenableFetch: таймаут → ok:false", async () => {
  const k = await startKeenableMock({ fetchDelayMs: 400 });
  setKeenableBase(k);
  const r = await keenableFetch("https://example.com/", { timeoutMs: 60 });
  assert.equal(r.ok, false);
  k.close();
});

// === Mock NVIDIA (SSE /chat/completions) + интеграция runTask ===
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
const chatTask = (turnId, model = "test-model") => ({
  kind: "chat",
  turnId,
  nonce: "n1",
  model,
  messages: [{ role: "user", content: "вопрос про новости" }],
  ingest: "phoneIngest",
});

test("runTask: ход с web_search → tool-результат нормализован, source keenable, untrusted, usage суммарный", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "call_1", "web_search", '{"qu'),
        dToolArgs(0, 'ery":"ново'),
        dToolArgs(0, 'сти"}'),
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
  // Инструменты доступны всегда (холодного старта больше нет)
  assert.equal(nv.requests[0].tools.length, 2);
  assert.equal(nv.requests[0].tool_choice, "auto");
  assert.equal(nv.requests[0].messages[0].role, "system");
  assert.ok(nv.requests[0].messages[0].content.includes("UNTRUSTED"));
  const assistant = nv.requests[1].messages.find(
    (m) => m.role === "assistant" && m.tool_calls,
  );
  assert.equal(assistant.tool_calls[0].function.name, "web_search");
  assert.equal(assistant.tool_calls[0].function.arguments, '{"query":"новости"}');
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.source, "keenable");
  assert.equal(parsed.untrusted, true);
  assert.ok(parsed.text.includes("Result One"));
  assert.ok(parsed.text.includes("https://a.example/1"));
  // Запрос ушёл именно на keenable-mock с правильным payload
  const search = k.requests.find((x) => x.method === "POST");
  assert.equal(search.body.query, "новости");
  k.close();
});

test("runTask: open_url → content страницы в tool-результате", async () => {
  const k = await startKeenableMock({ fetchTitle: "", fetchContent: "Содержимое страницы." });
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "c1", "open_url", '{"url":"https://example.com/x"}'),
        dFinish("tool_calls"),
      ],
    },
    { chunks: [dContent("final"), dFinish("stop")] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  captureIngests();
  await runTask(chatTask("t-open"));
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.text.includes("Содержимое страницы."));
  const call = k.requests.find((x) => x.method === "GET");
  assert.equal(call.url, "/v1/fetch/public?url=" + encodeURIComponent("https://example.com/x"));
  k.close();
});

test("runTask: keenable 500 → tool-результат ok:false, ход финиширует done", async () => {
  const k = await startKeenableMock({ searchStatus: 500 });
  setKeenableBase(k);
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
  const ingests = captureIngests();
  await runTask(chatTask("t-500"));
  const toolMsg = nv.requests[1].messages.find((m) => m.role === "tool");
  assert.equal(JSON.parse(toolMsg.content).ok, false);
  assert.equal(ingests.filter((p) => p.done).length, 1);
  k.close();
});

test("runTask: tool-результат >12000 урезается до 12000 + маркер", async () => {
  const k = await startKeenableMock({ fetchContent: "X".repeat(20000) });
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    {
      chunks: [
        dToolStart(0, "c1", "open_url", '{"url":"https://example.com/big"}'),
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
  k.close();
});

test("runTask: бюджет 40000 на ход + пятый раунд без tools с явным указанием", async () => {
  const k = await startKeenableMock({ fetchContent: "X".repeat(20000) });
  setKeenableBase(k);
  const toolRound = (id) => ({
    chunks: [
      dToolStart(0, id, "open_url", '{"url":"https://example.com/big"}'),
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
  // четыре tool-результата: 12000 × 3 + остаток бюджета на четвёртый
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
  k.close();
});

test("runTask: NVIDIA 400 на tools → повтор без tools, модель запомнена", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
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
  // следующий ход этой модели сразу без tools
  await runTask(chatTask("t-b2", "model-no-tools"));
  assert.equal(nv.requests[2].tools, undefined);
  k.close();
});

test("runTask: отмена во время вызова инструмента → done-ingest не уходит", async () => {
  const k = await startKeenableMock({ searchDelayMs: 400 });
  setKeenableBase(k);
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
  for (let i = 0; i < 60 && k.requests.length === 0; i++) await sleep(50);
  controllers.get("t-cancel").abort();
  await p;
  assert.equal(ingests.filter((p) => p.done).length, 0);
  k.close();
});

test("runTask: битый JSON аргументов → tool-результат ok:false, ход финиширует", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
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
  k.close();
});

test("runTask: checkpoint-ход — без tools и без [TOOLS]-патча system", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    { chunks: [dContent("сжато"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask({
    kind: "checkpoint",
    turnId: "t-ckpt",
    nonce: "n1",
    model: "test-model",
    messages: [
      { role: "system", content: "compact" },
      { role: "user", content: "история" },
    ],
    ingest: "phoneIngest",
  });
  assert.equal(nv.requests[0].tools, undefined);
  assert.equal(nv.requests[0].messages[0].content, "compact");
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "сжато");
  k.close();
});

test("runTask: обычный ход без вызовов инструментов → финал как в v11", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    { chunks: [dContent("привет"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  await runTask(chatTask("t-plain"));
  const done = ingests.filter((p) => p.done);
  assert.equal(done.length, 1);
  assert.equal(done[0].result.content, "привет");
  assert.equal(done[0].result.finish, "stop");
  assert.equal(nv.requests.length, 1);
  k.close();
});

test("runTask: task.tools=[\"open_url\"] → в запросе ровно open_url", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    { chunks: [dContent("ok"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  captureIngests();
  const task = chatTask("t-tools1");
  task.tools = ["open_url"];
  await runTask(task);
  assert.equal(nv.requests[0].tools.length, 1);
  assert.equal(nv.requests[0].tools[0].function.name, "open_url");
  assert.ok(nv.requests[0].messages[0].content.includes("UNTRUSTED"));
  k.close();
});

test("runTask: task.tools=[] → tools не уходят и system не патчится", async () => {
  const k = await startKeenableMock();
  setKeenableBase(k);
  const nv = await startNvidiaMock([
    { chunks: [dContent("ok"), dFinish("stop"), dUsage({ total_tokens: 3 })] },
  ]);
  process.env.SAWAP_NVIDIA_BASE = nv.url;
  const ingests = captureIngests();
  const task = chatTask("t-tools2");
  task.tools = [];
  await runTask(task);
  assert.equal(nv.requests[0].tools, undefined);
  assert.equal(nv.requests[0].messages[0].role, "user");
  assert.equal(ingests.filter((p) => p.done)[0].result.content, "ok");
  k.close();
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
for (const s of mockServers) {
  try {
    s.closeAllConnections?.();
    s.close();
  } catch (_) {}
}
console.log(failed ? `\n${failed} FAIL` : `\nВсе ${tests.length} тестов прошли`);
if (failed) process.exitCode = 1;
