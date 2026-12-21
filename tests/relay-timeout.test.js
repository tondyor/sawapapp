// postJson (relayHttp): POST с жёстким таймаутом. Без него sendTaskAsync
// внутри sweepTurns висит на мёртвом туннеле до дефолтных 300 с undici —
// эндпоинт не отвечает, клиент ловит свой 45-с таймаут, Mini App «молчит».
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { postJson, RELAY_TIMEOUT_MS } = await import("../tgcloud/lib/relayHttp.js");

test("молчащий сервер — отказ за таймаут, не за 300 с", { timeout: 5000 }, async () => {
  const srv = http.createServer(() => {}); // принимает, не отвечает
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const t0 = Date.now();
    await assert.rejects(
      postJson(fetch, `http://127.0.0.1:${srv.address().port}/task`, {}, {}, 300),
      /timeout|abort/i,
    );
    assert.ok(Date.now() - t0 < 2000, `ожидали <2s, получили ${Date.now() - t0}ms`);
  } finally {
    srv.close();
  }
});

test("живой сервер — POST проходит и возвращает Response", { timeout: 5000 }, async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true,"accepted":true}');
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const res = await postJson(fetch, `http://127.0.0.1:${srv.address().port}/task`, { "X-Test": "1" }, { a: 1 }, 1000);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.accepted, true);
  } finally {
    srv.close();
  }
});

test("дефолтный таймаут задан константой", () => {
  assert.equal(typeof RELAY_TIMEOUT_MS, "number");
  assert.ok(RELAY_TIMEOUT_MS >= 5000 && RELAY_TIMEOUT_MS <= 20000);
});

// В изоляторе Telegram Serverless нет AbortSignal (проба 21.12.2026:
// typeof AbortSignal/AbortController/setTimeout === "undefined") — безусловный
// AbortSignal.timeout валил ЛЮБУЮ отправку на телефон ("AbortSignal is not
// defined"), ходы висели до «Ответ задерживается». Здесь имитируем изолятор.
test("изолятор без AbortSignal — POST проходит, signal не нужен", { timeout: 5000 }, async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true,"accepted":true}');
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const had = globalThis.AbortSignal;
  globalThis.AbortSignal = undefined; // имитация изолятора
  try {
    const res = await postJson(fetch, `http://127.0.0.1:${srv.address().port}/task`, { a: 1 });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.accepted, true);
  } finally {
    if (had === undefined) delete globalThis.AbortSignal;
    else globalThis.AbortSignal = had;
    srv.close();
  }
});
