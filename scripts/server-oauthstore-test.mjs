// Тесты логического слоя oauthStore (state, шифрованное хранение, refresh).
// deps.dbq — Map-фейк интерфейса oauthDb (getOauth/upsertOauth/deleteOauth/
// getPending/insertPending/deletePending). Запуск: node scripts/server-oauthstore-test.mjs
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

const K1 = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";

// --- фейк dbq: таблицы oauth/pending/secrets в Map ---
function fakeDbq() {
  const oauth = new Map(); // key "tg:service" -> row
  const pending = new Map(); // state -> row
  const secrets = new Map(); // key -> row (app_secrets)
  return {
    oauth,
    pending,
    secrets,
    async getOauth(tgId, service) {
      return oauth.get(`${tgId}:${service}`) ?? null;
    },
    async upsertOauth(row) {
      oauth.set(`${row.tgId}:${row.service}`, { ...row });
    },
    async deleteOauth(tgId, service) {
      oauth.delete(`${tgId}:${service}`);
    },
    async getPending(state) {
      return pending.get(state) ?? null;
    },
    async insertPending(row) {
      pending.set(row.state, { ...row });
    },
    async deletePending(state) {
      pending.delete(state);
    },
    async getAppSecret(key) {
      return secrets.get(key) ?? null;
    },
    async upsertAppSecret(row) {
      secrets.set(row.key, { ...row });
    },
    async deleteAppSecret(key) {
      secrets.delete(key);
    },
  };
}

const KEYS = (async () => {
  const { deriveKeys } = await import("../tgcloud/lib/crypto.js");
  return deriveKeys(K1);
})();

const BUNDLE = { accessToken: "at_live", refreshToken: "rt_refresh", expiresIn: 28800, scope: "read write" };

await test("createPending: возвращает signed-state, пишет pending + PKCE-verifier", async () => {
  const { createPending } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  const { state, signed } = await createPending(
    { dbq, keys: await KEYS },
    { tgId: 42, service: "github", verifier: "pkce-verifier-abc" },
  );
  assert.ok(state, "nonce есть");
  assert.match(signed, /\./, "signed = payload.sig");
  const row = dbq.pending.get(state);
  assert.ok(row, "pending-строка в БД");
  assert.equal(row.tgId, 42);
  assert.equal(row.service, "github");
  assert.equal(row.verifier, "pkce-verifier-abc");
});

await test("consumePending: валидный payload → {tgId, code, verifier}; pending удаляется", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  const { signed } = await createPending(
    { dbq, keys: await KEYS },
    { tgId: 42, service: "github", verifier: "pkce-v-1" },
  );
  // фронт строит payload: base64url(signed|code)
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const payload = base64urlEncode(`${signed}|abc123`);
  const out = await consumePending(
    { dbq, keys: await KEYS },
    { payload, initDataTgId: 42, service: "github" },
  );
  assert.equal(out.tgId, 42);
  assert.equal(out.code, "abc123");
  assert.equal(out.verifier, "pkce-v-1");
  assert.equal(dbq.pending.size, 0, "state сгорел");
});

await test("consumePending: повторное использование → null", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const dbq = fakeDbq();
  const { signed } = await createPending({ dbq, keys: await KEYS }, { tgId: 42, service: "github" });
  const payload = base64urlEncode(`${signed}|abc`);
  await consumePending({ dbq, keys: await KEYS }, { payload, initDataTgId: 42, service: "github" });
  const again = await consumePending(
    { dbq, keys: await KEYS },
    { payload, initDataTgId: 42, service: "github" },
  );
  assert.equal(again, null);
});

await test("consumePending: чужой initData → null", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const dbq = fakeDbq();
  const { signed } = await createPending({ dbq, keys: await KEYS }, { tgId: 42, service: "gmail" });
  const payload = base64urlEncode(`${signed}|abc`);
  const out = await consumePending(
    { dbq, keys: await KEYS },
    { payload, initDataTgId: 99, service: "gmail" },
  );
  assert.equal(out, null);
});

await test("consumePending: чужой service → null", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const dbq = fakeDbq();
  const { signed } = await createPending({ dbq, keys: await KEYS }, { tgId: 42, service: "github" });
  const payload = base64urlEncode(`${signed}|abc`);
  const out = await consumePending(
    { dbq, keys: await KEYS },
    { payload, initDataTgId: 42, service: "gmail" },
  );
  assert.equal(out, null);
});

await test("consumePending: просроченный (TTL 10 мин) → null", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const { base64urlEncode, deriveKeys } = await import("../tgcloud/lib/crypto.js");
  const keys = await deriveKeys(K1);
  const dbq = fakeDbq();
  const { state, signed } = await createPending({ dbq, keys }, { tgId: 42, service: "github" });
  // Подменяем ts в подписи нельзя — вместо этого ждём невозможное; имитируем
  // просрочку подписью payload с прошлым ts через прямой signState.
  const { signState } = await import("../tgcloud/lib/crypto.js");
  const oldSigned = await signState(keys, {
    tg: 42,
    service: "github",
    nonce: state,
    ts: Date.now() - 700000,
  });
  const payload = base64urlEncode(`${oldSigned}|abc`);
  const out = await consumePending({ dbq, keys }, { payload, initDataTgId: 42, service: "github" });
  assert.equal(out, null);
});

await test("saveTokens→mcpTokensForTask: шифротекст в БД, наружу — access", async () => {
  const { saveTokens, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens(
    { dbq, keys: await KEYS },
    { tgId: 42, service: "github", bundle: BUNDLE, scope: "read write", accountLabel: "" },
  );
  const row = dbq.oauth.get("42:github");
  assert.ok(row.enc.access.ct && row.enc.access.iv, "шифротекст на месте");
  assert.ok(!JSON.stringify(row).includes("at_live"), "открытого токена в БД нет");
  const out = await mcpTokensForTask({ dbq, keys: await KEYS, fetch: async () => { throw new Error("no net"); } }, { tgId: 42 });
  assert.equal(out.github, "at_live", "access расшифрован для задания");
  assert.equal(out.gmail, undefined, "неподключенный сервис не входит");
  assert.equal(row.status, "ok");
});

await test("mcpTokensForTask: просроченный access → refresh по token_endpoint (без секрета)", async () => {
  const { saveTokens, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens(
    { dbq, keys: await KEYS },
    { tgId: 7, service: "gmail", bundle: { ...BUNDLE, accessToken: "at_old", refreshToken: "rt_old", expiresIn: -1000 }, scope: "s", accountLabel: "" },
  );
  let refreshCalls = 0;
  const fetchMock = async (url, init) => {
    if (String(url) === "https://auth.example.com/token") {
      refreshCalls++;
      const p = new URLSearchParams(init.body);
      assert.equal(p.get("grant_type"), "refresh_token");
      assert.equal(p.get("client_secret"), null, "публичный клиент — без секрета");
      return new Response(JSON.stringify({ access_token: "at_new", expires_in: 3600 }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const out = await mcpTokensForTask(
    { dbq, keys: await KEYS, fetch: fetchMock, clientIds: { gmail: { clientId: "c", tokenEndpoint: "https://auth.example.com/token" } } },
    { tgId: 7 },
  );
  assert.equal(refreshCalls, 1);
  assert.equal(out.gmail, "at_new");
  const row = dbq.oauth.get("7:gmail");
  assert.ok(row.expiresAt > Date.now(), "expiresAt обновлён");
});

await test("mcpTokensForTask: invalid_grant → сервис пропущен, status=needs_reauth", async () => {
  const { saveTokens, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens(
    { dbq, keys: await KEYS },
    { tgId: 8, service: "gmail", bundle: { ...BUNDLE, accessToken: "at_old", refreshToken: "rt_dead", expiresIn: -1000 }, scope: "s", accountLabel: "" },
  );
  const fetchMock = async () =>
    new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  const out = await mcpTokensForTask(
    { dbq, keys: await KEYS, fetch: fetchMock, clientIds: { gmail: { clientId: "c", tokenEndpoint: "https://auth.example.com/token" } } },
    { tgId: 8 },
  );
  assert.equal(out.gmail, undefined);
  const row = dbq.oauth.get("8:gmail");
  assert.equal(row.status, "needs_reauth");
});

await test("deleteEntry: строка удалена — наружу ничего не отдаётся", async () => {
  const { saveTokens, deleteEntry, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens({ dbq, keys: await KEYS }, { tgId: 5, service: "github", bundle: BUNDLE, scope: "", accountLabel: "o" });
  await deleteEntry({ dbq, keys: await KEYS }, { tgId: 5, service: "github" });
  const out = await mcpTokensForTask({ dbq, keys: await KEYS, fetch: async () => { throw new Error("x"); } }, { tgId: 5 });
  assert.equal(out.github, undefined);
});

await test("mcpTokensForTask: пустая БД → пустой объект", async () => {
  const { mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const out = await mcpTokensForTask({ dbq: fakeDbq(), keys: await KEYS, fetch: async () => { throw new Error("x"); } }, { tgId: 1 });
  assert.deepEqual(out, {});
});

await test("mcpClientMeta: кэш DCR-клиента в app_secrets (шифротекстом)", async () => {
  const { saveMcpClientMeta, loadMcpClientMeta } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  const meta = { clientId: "dcr-1", tokenEndpoint: "https://auth.example.com/token", scope: "read write" };
  await saveMcpClientMeta({ dbq, keys: await KEYS }, { service: "github", meta });
  const raw = dbq.secrets.get("mcp:github");
  assert.ok(raw, "блоб в app_secrets");
  assert.ok(!JSON.stringify(raw).includes("auth.example.com"), "endpoints в шифротексте, не открытым текстом");
  const back = await loadMcpClientMeta({ dbq, keys: await KEYS }, { service: "github" });
  assert.equal(back.clientId, "dcr-1");
  assert.equal(back.tokenEndpoint, meta.tokenEndpoint);
});

await test("getAccessToken: расшифровывает access, без refresh-логики", async () => {
  const { saveTokens, getAccessToken } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens({ dbq, keys: await KEYS }, { tgId: 11, service: "github", bundle: BUNDLE, scope: "", accountLabel: "o" });
  assert.equal(await getAccessToken({ dbq, keys: await KEYS }, { tgId: 11, service: "github" }), "at_live");
  assert.equal(await getAccessToken({ dbq, keys: await KEYS }, { tgId: 12, service: "github" }), null);
});

await test("consumePending: service опущен — берётся из подписи state", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const dbq = fakeDbq();
  const { signed } = await createPending({ dbq, keys: await KEYS }, { tgId: 42, service: "gmail" });
  const payload = base64urlEncode(`${signed}|code9`);
  const out = await consumePending({ dbq, keys: await KEYS }, { payload, initDataTgId: 42 });
  assert.equal(out.service, "gmail");
  assert.equal(out.code, "code9");
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
