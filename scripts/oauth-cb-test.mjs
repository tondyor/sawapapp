// Тесты мостовой логики OAuth-колбэка (src/lib/oauthCb.js).
// Запуск: npm run test:web
import assert from "node:assert/strict";

const fail = [];
const ok = [];
async function test(name, fn) {
  try {
    await fn();
    ok.push(name);
  } catch (e) {
    fail.push(`${name}: ${e?.message ?? e}`);
  }
}

await test("parseCallbackParams: code+state извлекаются", async () => {
  const { parseCallbackParams } = await import("../src/lib/oauthCb.js");
  const out = parseCallbackParams("?code=abc123&state=S1.aBc");
  assert.deepEqual(out, { code: "abc123", state: "S1.aBc" });
});

await test("parseCallbackParams: нет code или state → null", async () => {
  const { parseCallbackParams } = await import("../src/lib/oauthCb.js");
  assert.equal(parseCallbackParams("?code=abc"), null);
  assert.equal(parseCallbackParams("?state=S"), null);
  assert.equal(parseCallbackParams(""), null);
});

await test("buildBridgePayload: cb_ + base64url(signed|code), алфавит startapp", async () => {
  const { buildBridgePayload } = await import("../src/lib/oauthCb.js");
  const p = buildBridgePayload("S1.aBc", "abc123");
  assert.ok(p.startsWith("cb_"), "префикс cb_");
  assert.doesNotMatch(p.slice(3), /[^A-Za-z0-9_-]/, "алфавит A-Za-z0-9_-");
});

await test("parseBridgePayload: симметрично build, спецсимволы кода живы", async () => {
  const { buildBridgePayload, parseBridgePayload } = await import("../src/lib/oauthCb.js");
  const signed = "eyJ0ZyI6NDJ9.c2lnbmF0dXJl";
  const code = "4/0AVG7equence+With/Slashes=dQ";
  const payload = buildBridgePayload(signed, code);
  assert.deepEqual(parseBridgePayload(payload), { signed, code });
});

await test("parseBridgePayload: мусор → null", async () => {
  const { parseBridgePayload } = await import("../src/lib/oauthCb.js");
  assert.equal(parseBridgePayload(""), null);
  assert.equal(parseBridgePayload("nope"), null);
  assert.equal(parseBridgePayload("cb_!!!недопустимо"), null);
});

await test("buildTmeUrl: t.me/<bot>?startapp=<payload>", async () => {
  const { buildTmeUrl, BOT_USERNAME } = await import("../src/lib/oauthCb.js");
  const url = buildTmeUrl("cb_xxx");
  assert.ok(url.startsWith(`https://t.me/${BOT_USERNAME}?startapp=cb_xxx`), url);
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
