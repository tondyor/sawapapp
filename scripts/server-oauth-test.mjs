// Тесты оставшихся хелперов oauth.js (провайдерский OAuth удалён —
// подключение через MCP Authorization, см. server-mcpauth-test.mjs).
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

await test("константы: MINIAPP_URL и адреса MCP-серверов", async () => {
  const { MINIAPP_URL, MCP_SERVERS } = await import("../tgcloud/lib/oauth.js");
  assert.equal(MINIAPP_URL, "https://app8872967138.tgcloud.ai/");
  assert.equal(MCP_SERVERS.github, "https://api.githubcopilot.com/mcp/");
  assert.equal(MCP_SERVERS.gmail, "https://gmailmcp.googleapis.com/mcp/v1");
});

await test("fetchBotUsername: getMe → username; ошибка HTTP → throw", async () => {
  const { fetchBotUsername } = await import("../tgcloud/lib/oauth.js");
  const f = async (url) => {
    assert.ok(url.includes("api.telegram.org/bot"), url);
    return new Response(JSON.stringify({ ok: true, result: { username: "sawap_bot" } }), { status: 200 });
  };
  assert.equal(await fetchBotUsername({ fetch: f }, "T"), "sawap_bot");
  const fBad = async () => new Response("{}", { status: 401 });
  await assert.rejects(() => fetchBotUsername({ fetch: fBad }, "T"), /HTTP 401/);
});

await test("mcpAuth: MCP_SERVERS совпадают с oauth.js (единый источник истины)", async () => {
  const a = await import("../tgcloud/lib/oauth.js");
  const b = await import("../tgcloud/lib/mcpAuth.js");
  assert.deepEqual(a.MCP_SERVERS, b.MCP_SERVERS);
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
