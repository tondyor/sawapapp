// Тесты MCP Authorization flow (tgcloud/lib/mcpAuth.js) — по спецификации MCP:
// 401-challenge → resource metadata → AS metadata → dynamic client registration
// → authorize (PKCE S256) → exchange → refresh. Все сеть — через deps.fetch.
// Запуск: node scripts/server-mcpauth-test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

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

function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const r of routes) {
      if (r.match(String(url), init)) {
        const { status = 200, body = {}, headers = {} } = r.reply(init, calls.length);
        return new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json", ...headers },
        });
      }
    }
    return new Response("not found", { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const MCP_URL = "https://mcp.example.com/mcp/v1";
const RM_URL = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp/v1";
const AS = "https://auth.example.com";
const RESOURCE_META = {
  resource: MCP_URL,
  authorization_servers: [AS],
  scopes_supported: ["read", "write"],
};
const AS_META = {
  issuer: AS,
  registration_endpoint: `${AS}/register`,
  authorization_endpoint: `${AS}/authorize`,
  token_endpoint: `${AS}/token`,
  revocation_endpoint: `${AS}/revoke`,
  scopes_supported: ["read", "write"],
  code_challenge_methods_supported: ["S256"],
};

const ROUTES = [
  {
    match: (u) => u === MCP_URL,
    reply: () => ({
      status: 401,
      body: {},
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${RM_URL}"` },
    }),
  },
  { match: (u) => u === RM_URL, reply: () => ({ status: 200, body: RESOURCE_META }) },
  { match: (u) => u === `${AS}/.well-known/oauth-authorization-server`, reply: () => ({ status: 200, body: AS_META }) },
  {
    match: (u) => u === `${AS}/register`,
    reply: (init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.redirect_uris[0], "https://app8872967138.tgcloud.ai/");
      assert.equal(body.token_endpoint_auth_method, "none");
      assert.ok(body.grant_types.includes("authorization_code"));
      assert.ok(body.grant_types.includes("refresh_token"));
      return { status: 201, body: { client_id: "dcr-client-1", client_id_issued_at: 1 } };
    },
  },
];

await test("discoverAuth: 401 → WWW-Authenticate → resource → AS metadata", async () => {
  const { discoverAuth } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch(ROUTES);
  const out = await discoverAuth({ fetch: f }, MCP_URL);
  assert.equal(out.resourceUrl, RM_URL);
  assert.equal(out.asUrl, AS);
  assert.equal(out.asMeta.token_endpoint, `${AS}/token`);
  assert.equal(out.asMeta.registration_endpoint, `${AS}/register`);
  assert.ok(out.scopesSupported.includes("read"));
});

await test("discoverAuth: без WWW-Authenticate — well-known fallback", async () => {
  const { discoverAuth } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch([
    { match: (u) => u === MCP_URL, reply: () => ({ status: 401, body: {} }) },
    { match: (u) => u === "https://mcp.example.com/.well-known/oauth-protected-resource", reply: () => ({ status: 200, body: RESOURCE_META }) },
    { match: (u) => u === `${AS}/.well-known/oauth-authorization-server`, reply: () => ({ status: 200, body: AS_META }) },
  ]);
  const out = await discoverAuth({ fetch: f }, MCP_URL);
  assert.equal(out.asUrl, AS);
});

await test("discoverAuth: AS metadata через path-inserted well-known", async () => {
  const { discoverAuth } = await import("../tgcloud/lib/mcpAuth.js");
  // AS URL с путём: well-known вставляется после origin (RFC 8414 §3.1)
  const AS_PATH = "https://auth.example.com/oauth2";
  const f = mockFetch([
    { match: (u) => u === MCP_URL, reply: () => ({ status: 401, body: {}, headers: { "WWW-Authenticate": `Bearer resource_metadata="${RM_URL}"` } }) },
    { match: (u) => u === RM_URL, reply: () => ({ status: 200, body: { ...RESOURCE_META, authorization_servers: [AS_PATH] } }) },
    { match: (u) => u === "https://auth.example.com/.well-known/oauth-authorization-server/oauth2", reply: () => ({ status: 200, body: AS_META }) },
  ]);
  const out = await discoverAuth({ fetch: f }, MCP_URL);
  assert.equal(out.asMeta.token_endpoint, `${AS}/token`);
});

await test("registerClient: DCR → client_id, без секретов", async () => {
  const { registerClient } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch(ROUTES);
  const out = await registerClient({ fetch: f }, AS_META, {
    redirectUri: "https://app8872967138.tgcloud.ai/",
    clientName: "SAWAP",
    scope: "read write",
  });
  assert.equal(out.clientId, "dcr-client-1");
  assert.equal(out.clientSecret ?? "", "", "публичный клиент — секрет не требуется");
});

await test("registerClient: нет registration_endpoint → ошибка dcr_unsupported", async () => {
  const { registerClient } = await import("../tgcloud/lib/mcpAuth.js");
  await assert.rejects(
    () => registerClient({ fetch: async () => new Response("{}", { status: 200 }) }, { ...AS_META, registration_endpoint: undefined }, { redirectUri: "x", clientName: "n", scope: "s" }),
    /dcr_unsupported/,
  );
});

await test("pkcePair: challenge = base64url(sha256(verifier)), алфавит верный", async () => {
  const { pkcePair } = await import("../tgcloud/lib/mcpAuth.js");
  const { verifier, challenge } = pkcePair();
  assert.doesNotMatch(verifier, /[^A-Za-z0-9_-]/);
  assert.doesNotMatch(challenge, /[^A-Za-z0-9_-]/);
  assert.equal(verifier.length >= 64, true);
  const expected = createHash("sha256").update(verifier).digest("base64url");
  assert.equal(challenge, expected);
});

await test("buildAuthorizeUrlMcp: response_type/client_id/PKCE/state/scope", async () => {
  const { buildAuthorizeUrlMcp } = await import("../tgcloud/lib/mcpAuth.js");
  const url = buildAuthorizeUrlMcp(AS_META, {
    clientId: "dcr-client-1",
    redirectUri: "https://app8872967138.tgcloud.ai/",
    state: "S1.aBc",
    challenge: "ch_123",
    scope: "read write",
  });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, `${AS}/authorize`);
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("client_id"), "dcr-client-1");
  assert.equal(u.searchParams.get("code_challenge"), "ch_123");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("scope"), "read write");
  assert.ok(u.searchParams.get("state").length > 0);
});

await test("exchangeCodeMcp: form на token_endpoint с code_verifier", async () => {
  const { exchangeCodeMcp } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch([
    {
      match: (u) => u === `${AS}/token`,
      reply: (init) => {
        const p = new URLSearchParams(init.body);
        assert.equal(p.get("grant_type"), "authorization_code");
        assert.equal(p.get("code"), "auth-code");
        assert.equal(p.get("code_verifier"), "verifier-abc");
        assert.equal(p.get("client_id"), "dcr-client-1");
        return { status: 200, body: { access_token: "at_1", refresh_token: "rt_1", expires_in: 3600 } };
      },
    },
  ]);
  const out = await exchangeCodeMcp({ fetch: f }, `${AS}/token`, {
    code: "auth-code",
    clientId: "dcr-client-1",
    redirectUri: "https://app8872967138.tgcloud.ai/",
    verifier: "verifier-abc",
  });
  assert.equal(out.accessToken, "at_1");
  assert.equal(out.refreshToken, "rt_1");
});

await test("refreshMcpTokens: grant_type=refresh_token, без client_secret", async () => {
  const { refreshMcpTokens } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch([
    {
      match: (u) => u === `${AS}/token`,
      reply: (init) => {
        const p = new URLSearchParams(init.body);
        assert.equal(p.get("grant_type"), "refresh_token");
        assert.equal(p.get("client_secret"), null, "публичный клиент без секрета");
        return { status: 200, body: { access_token: "at_2", expires_in: 3600 } };
      },
    },
  ]);
  const out = await refreshMcpTokens({ fetch: f }, `${AS}/token`, {
    refreshToken: "rt_1",
    clientId: "dcr-client-1",
  });
  assert.equal(out.accessToken, "at_2");
});

await test("revokeMcpToken: POST revocation_endpoint; нет endpoint — молча ок", async () => {
  const { revokeMcpToken } = await import("../tgcloud/lib/mcpAuth.js");
  const f = mockFetch([
    { match: (u) => u === `${AS}/revoke`, reply: () => ({ status: 200, body: {} }) },
  ]);
  await revokeMcpToken({ fetch: f }, `${AS}/revoke`, { token: "t", clientId: "c" });
  await revokeMcpToken({ fetch: f }, "", { token: "t", clientId: "c" });
});

await test("401-пробник: initialize без токена (JSON-RPC)", async () => {
  const { discoverAuth } = await import("../tgcloud/lib/mcpAuth.js");
  let sawBody = null;
  const f = mockFetch([
    {
      match: (u) => u === MCP_URL,
      reply: (init) => {
        sawBody = JSON.parse(init.body);
        return { status: 401, body: {}, headers: { "WWW-Authenticate": `Bearer resource_metadata="${RM_URL}"` } };
      },
    },
    { match: (u) => u === RM_URL, reply: () => ({ status: 200, body: RESOURCE_META }) },
    { match: (u) => u === `${AS}/.well-known/oauth-authorization-server`, reply: () => ({ status: 200, body: AS_META }) },
  ]);
  await discoverAuth({ fetch: f }, MCP_URL);
  assert.equal(sawBody.method, "initialize", "пробник — initialize JSON-RPC");
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
