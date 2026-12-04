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
srv.close();
console.log(failed ? `\n${failed} FAIL` : `\nВсе ${tests.length} тестов прошли`);
if (failed) process.exitCode = 1;
