// При ошибке соединения посреди стрима накопленный текст НЕ теряется:
// финал уходит в ingest с error И частичным result, чтобы chain сохранил
// его как ответ с пометкой об ошибке (сейчас catch шлёт только error).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { runTask, __testHooks } = await import("../phone/agent.mjs");

test("обрыв потока сохраняет уже полученный текст", { timeout: 10000 }, async () => {
  const captured = [];
  __testHooks.ingest = async (task, patch) => {
    captured.push(patch);
    return true;
  };
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"ab"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"cd"}}]}\n\n');
    setTimeout(() => res.destroy(), 80); // обрыв соединения
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.SAWAP_NVIDIA_BASE = `http://127.0.0.1:${srv.address().port}`;
  process.env.SAWAP_NV_HEADERS_TIMEOUT_MS = "2000";
  process.env.SAWAP_NV_IDLE_TIMEOUT_MS = "3000";
  try {
    await runTask({
      kind: "chat",
      turnId: "partial-t1",
      nonce: "p1",
      model: "test-model",
      messages: [{ role: "user", content: "hi" }],
      opts: { temperature: 0.7, maxTokens: 16 },
    });
    const done = captured.find((p) => p.done);
    assert.ok(done, "финал должен дойти");
    assert.ok(String(done.error || "").length > 0, "ошибка должна быть указана");
    assert.equal(done.result?.content, "abcd", "частичный текст обязан сохраниться");
  } finally {
    __testHooks.ingest = null;
    srv.close();
  }
});
