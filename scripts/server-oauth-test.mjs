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

await test("buildGithubSetupUrl: manifest-ссылка с правами и callback", async () => {
  const { buildGithubSetupUrl } = await import("../tgcloud/lib/oauth.js");
  const url = buildGithubSetupUrl({
    redirectUrl: "https://app8872967138.tgcloud.ai/?ghsetup=1",
    callbackUrl: "https://app8872967138.tgcloud.ai/",
  });
  assert.ok(url.startsWith("https://github.com/settings/apps/new?manifest="), url);
  const manifest = JSON.parse(
    decodeURIComponent(url.split("manifest=")[1]),
  );
  assert.equal(manifest.public, true);
  assert.equal(manifest.redirect_url, "https://app8872967138.tgcloud.ai/?ghsetup=1");
  assert.deepEqual(manifest.callback_urls, ["https://app8872967138.tgcloud.ai/"]);
  assert.equal(manifest.default_permissions.contents, "write");
  assert.equal(manifest.default_permissions.issues, "write");
  assert.equal(manifest.default_permissions.metadata, "read");
  assert.equal(manifest.hook_attributes.active, false);
});

await test("convertManifest: POST conversions → clientId/clientSecret/slug (без авторизации)", async () => {
  const { convertManifest } = await import("../tgcloud/lib/oauth.js");
  let seen = null;
  const f = async (url, init) => {
    seen = { url: String(url), method: init?.method, headers: init?.headers };
    return new Response(
      JSON.stringify({
        id: 1,
        slug: "sawap-mcp",
        client_id: "Iv1.auto123",
        client_secret: "sec_auto",
        pem: "-----BEGIN RSA PRIVATE KEY-----",
        webhook_secret: "whsec",
      }),
      { status: 201 },
    );
  };
  const out = await convertManifest({ fetch: f }, "manifest-code-1");
  assert.ok(seen.url.includes("api.github.com/app_manifest/manifest-code-1/conversions"), seen.url);
  assert.equal(seen.method, "POST");
  assert.equal(out.clientId, "Iv1.auto123");
  assert.equal(out.clientSecret, "sec_auto");
  assert.equal(out.slug, "sawap-mcp");
  assert.equal(out.pem, undefined, "pem не сохраняем (webhooks/JWT не используются)");
});

await test("convertManifest: HTTP 422 → throw", async () => {
  const { convertManifest } = await import("../tgcloud/lib/oauth.js");
  const f = async () => new Response("{}", { status: 422 });
  await assert.rejects(() => convertManifest({ fetch: f }, "bad"), /HTTP 422/);
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
