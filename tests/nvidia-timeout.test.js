// Таймауты запроса к NVIDIA с телефона:
// 1) сервер не отвечает заголовками — задание падает с понятной ошибкой
//    за SAWAP_NV_HEADERS_TIMEOUT_MS, а не за дефолтные 300 с undici;
// 2) поток встал после начала — падает по idle-таймауту.
// Ошибки должны быть честными (текст причины), финал доходит в ingest.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { runTask, __testHooks } = await import("../phone/agent.mjs");

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function withMocks(fn) {
  const captured = [];
  __testHooks.ingest = async (task, patch) => {
    captured.push(patch);
    return true;
  };
  try {
    return await fn(captured);
  } finally {
    __testHooks.ingest = null;
  }
}

const TASK = (turnId) => ({
  kind: "chat",
  turnId,
  nonce: "t-nonce",
  model: "test-model",
  messages: [{ role: "user", content: "hi" }],
  opts: { temperature: 0.7, maxTokens: 16 },
});

test("нет заголовков за лимит — быстрая честная ошибка, не 300 с", { timeout: 10000 }, async () => {
  await withMocks(async (captured) => {
    const { srv, port } = await listen(() => {}); // молчит, заголовки не шлёт
    process.env.SAWAP_NVIDIA_BASE = `http://127.0.0.1:${port}`;
    process.env.SAWAP_NV_HEADERS_TIMEOUT_MS = "400";
    process.env.SAWAP_NV_IDLE_TIMEOUT_MS = "300";
    const t0 = Date.now();
    try {
      await runTask(TASK("hdr-t1"));
      assert.ok(Date.now() - t0 < 5000, `ожидали отказ <5s, получили ${Date.now() - t0}ms`);
      const done = captured.find((p) => p.done);
      assert.ok(done, "финал должен дойти до ingest");
      assert.match(String(done.error), /нет ответа|headers/i);
    } finally {
      srv.close();
    }
  });
});

test("поток встал после начала — idle-таймаут с честной ошибкой", { timeout: 10000 }, async () => {
  await withMocks(async (captured) => {
    const { srv, port } = await listen((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
      // дальше молчит
    });
    process.env.SAWAP_NVIDIA_BASE = `http://127.0.0.1:${port}`;
    process.env.SAWAP_NV_HEADERS_TIMEOUT_MS = "2000";
    process.env.SAWAP_NV_IDLE_TIMEOUT_MS = "300";
    const t0 = Date.now();
    try {
      await runTask(TASK("idle-t1"));
      assert.ok(Date.now() - t0 < 5000, `ожидали отказ <5s, получили ${Date.now() - t0}ms`);
      const done = captured.find((p) => p.done);
      assert.ok(done, "финал должен дойти до ingest");
      assert.match(String(done.error), /молчит|idle/i);
    } finally {
      srv.close();
    }
  });
});
