// Тесты oauth-клиента провайдеров (tgcloud/lib/oauth.js) — чистые функции
// с инъекцией deps.fetch. Запуск: npm run test:server (чейн после crypto).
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

// --- mock fetch: перехват запросов, заготовленные ответы ---
function mockFetch(routes) {
  // routes: [{ match(url, init) -> bool, reply(init) -> {status, body} }]
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const r of routes) {
      if (r.match(String(url), init)) {
        const { status = 200, body = {} } = r.reply(init, calls.length);
        return new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    return new Response("not found", { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const CLIENT = {
  clientId: "Iv1.client123",
  clientSecret: "secret456",
  redirectUri: "https://app8872967138.tgcloud.ai/",
};

await test("buildAuthorizeUrl github: точный URL без scope", async () => {
  const { buildAuthorizeUrl } = await import("../tgcloud/lib/oauth.js");
  const url = buildAuthorizeUrl("github", { ...CLIENT, state: "S1.aBc" });
  assert.ok(
    url.startsWith("https://github.com/login/oauth/authorize?"),
    url,
  );
  assert.ok(url.includes("client_id=Iv1.client123"), url);
  assert.ok(url.includes("redirect_uri=" + encodeURIComponent(CLIENT.redirectUri)), url);
  assert.ok(url.includes("state=" + encodeURIComponent("S1.aBc")), url);
  assert.ok(!url.includes("scope="), "GitHub Apps не передают scope в authorize");
});

await test("buildAuthorizeUrl gmail: три скоупа + offline + consent", async () => {
  const { buildAuthorizeUrl } = await import("../tgcloud/lib/oauth.js");
  const url = buildAuthorizeUrl("gmail", { ...CLIENT, state: "S2" });
  assert.ok(url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"), url);
  assert.ok(url.includes("access_type=offline"), url);
  assert.ok(url.includes("prompt=consent"), url);
  for (const s of ["gmail.readonly", "gmail.compose", "gmail.send"]) {
    assert.ok(url.includes(encodeURIComponent(`https://www.googleapis.com/auth/${s}`)), `${s} в scope`);
  }
});

await test("buildAuthorizeUrl: неизвестный сервис бросает", async () => {
  const { buildAuthorizeUrl } = await import("../tgcloud/lib/oauth.js");
  assert.throws(() => buildAuthorizeUrl("nope", { ...CLIENT, state: "x" }));
});

await test("exchangeCode github: POST на access_token с Accept: application/json", async () => {
  const { exchangeCode } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u) => u === "https://github.com/login/oauth/access_token",
      reply: (init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.code, "abc");
        assert.equal(body.client_id, "Iv1.client123");
        assert.equal(body.client_secret, "secret456");
        assert.equal(init.headers.Accept, "application/json");
        return {
          status: 200,
          body: { access_token: "gho_t1", refresh_token: "ghr_r1", expires_in: 28800, scope: "" },
        };
      },
    },
  ]);
  const out = await exchangeCode({ fetch: f }, "github", { ...CLIENT, code: "abc" });
  assert.equal(out.accessToken, "gho_t1");
  assert.equal(out.refreshToken, "ghr_r1");
  assert.equal(out.expiresIn, 28800);
});

await test("exchangeCode gmail: form-encoded на oauth2.googleapis.com/token", async () => {
  const { exchangeCode } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u) => u === "https://oauth2.googleapis.com/token",
      reply: (init) => {
        const p = new URLSearchParams(init.body);
        assert.equal(p.get("code"), "4/0Axyz");
        assert.equal(p.get("client_id"), "Iv1.client123");
        assert.equal(p.get("redirect_uri"), CLIENT.redirectUri);
        return {
          status: 200,
          body: { access_token: "ya29.t1", refresh_token: "1//0r1", expires_in: 3600, scope: "a b" },
        };
      },
    },
  ]);
  const out = await exchangeCode({ fetch: f }, "gmail", { ...CLIENT, code: "4/0Axyz" });
  assert.equal(out.accessToken, "ya29.t1");
  assert.equal(out.refreshToken, "1//0r1");
  assert.equal(out.expiresIn, 3600);
  assert.equal(out.scope, "a b");
});

await test("exchangeCode: HTTP 401 → throw 'HTTP 401' без тела ответа", async () => {
  const { exchangeCode } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    { match: () => true, reply: () => ({ status: 401, body: { error: "bad_verification_code SUPERSECRET" } }) },
  ]);
  await assert.rejects(
    () => exchangeCode({ fetch: f }, "github", { ...CLIENT, code: "x" }),
    (e) => e.message === "HTTP 401",
  );
});

await test("refreshTokens github: grant_type=refresh_token", async () => {
  const { refreshTokens } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: () => true,
      reply: (init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.grant_type, "refresh_token");
        assert.equal(body.refresh_token, "ghr_old");
        return { status: 200, body: { access_token: "gho_t2", refresh_token: "ghr_r2", expires_in: 28800 } };
      },
    },
  ]);
  const out = await refreshTokens({ fetch: f }, "github", {
    refreshToken: "ghr_old",
    clientId: "Iv1.client123",
    clientSecret: "secret456",
  });
  assert.equal(out.accessToken, "gho_t2");
  assert.equal(out.refreshToken, "ghr_r2");
});

await test("refreshTokens gmail: form-encoded grant_type=refresh_token", async () => {
  const { refreshTokens } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: () => true,
      reply: (init) => {
        const p = new URLSearchParams(init.body);
        assert.equal(p.get("grant_type"), "refresh_token");
        assert.equal(p.get("refresh_token"), "1//0old");
        return { status: 200, body: { access_token: "ya29.t2", expires_in: 3600 } };
      },
    },
  ]);
  const out = await refreshTokens({ fetch: f }, "gmail", {
    refreshToken: "1//0old",
    clientId: "Iv1.client123",
    clientSecret: "secret456",
  });
  assert.equal(out.accessToken, "ya29.t2");
  assert.equal(out.refreshToken, null, "google может не вернуть новый refresh");
});

await test("revokeToken github: DELETE /applications/{client_id}/token c Basic auth", async () => {
  const { revokeToken } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u, init) =>
        u === "https://api.github.com/applications/Iv1.client123/token" && init.method === "DELETE",
      reply: (init) => {
        assert.ok(
          String(init.headers.Authorization).startsWith("Basic "),
          "Basic auth client_id:client_secret",
        );
        return { status: 204, body: "" };
      },
    },
  ]);
  await revokeToken({ fetch: f }, "github", { token: "gho_t1", clientId: "Iv1.client123", clientSecret: "secret456" });
  assert.equal(f.calls.length, 1);
});

await test("revokeToken gmail: POST oauth2.googleapis.com/revoke", async () => {
  const { revokeToken } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    { match: (u) => u === "https://oauth2.googleapis.com/revoke", reply: () => ({ status: 200, body: {} }) },
  ]);
  await revokeToken({ fetch: f }, "gmail", { token: "ya29.t1" });
});

await test("revokeToken: ошибка сети не бросает (best-effort)", async () => {
  const { revokeToken } = await import("../tgcloud/lib/oauth.js");
  await revokeToken({ fetch: async () => { throw new Error("offline"); } }, "github", {
    token: "t",
    clientId: "c",
    clientSecret: "s",
  });
});

await test("fetchAccountLabel github: GET /user → login", async () => {
  const { fetchAccountLabel } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u) => u === "https://api.github.com/user",
      reply: (init) => {
        assert.equal(init.headers.Authorization, "Bearer gho_t1");
        return { status: 200, body: { login: "octocat" } };
      },
    },
  ]);
  assert.equal(await fetchAccountLabel({ fetch: f }, "github", "gho_t1"), "octocat");
});

await test("fetchAccountLabel gmail: userinfo → email", async () => {
  const { fetchAccountLabel } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u) => u === "https://www.googleapis.com/oauth2/v3/userinfo",
      reply: () => ({ status: 200, body: { email: "me@gmail.com" } }),
    },
  ]);
  assert.equal(await fetchAccountLabel({ fetch: f }, "gmail", "ya29.t1"), "me@gmail.com");
});

await test("fetchInstallations github: список установок; gmail → []", async () => {
  const { fetchInstallations } = await import("../tgcloud/lib/oauth.js");
  const f = mockFetch([
    {
      match: (u) => u === "https://api.github.com/user/installations",
      reply: () => ({
        status: 200,
        body: { installations: [{ id: 1, account: { login: "acme" } }] },
      }),
    },
  ]);
  const out = await fetchInstallations({ fetch: f }, "gho_t1");
  assert.equal(out.length, 1);
  assert.equal(out[0].accountLogin, "acme");
  assert.deepEqual(await fetchInstallations({ fetch: f }, "t", "gmail"), []);
});

await test("константы: MINIAPP_URL и адреса MCP-серверов", async () => {
  const { MINIAPP_URL, MCP_SERVERS } = await import("../tgcloud/lib/oauth.js");
  assert.equal(MINIAPP_URL, "https://app8872967138.tgcloud.ai/");
  assert.equal(MCP_SERVERS.github, "https://api.githubcopilot.com/mcp/");
  assert.equal(MCP_SERVERS.gmail, "https://gmailmcp.googleapis.com/mcp/v1");
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
