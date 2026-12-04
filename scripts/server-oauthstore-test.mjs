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

// --- фейк dbq: таблицы oauth/pending в Map ---
function fakeDbq() {
  const oauth = new Map(); // key "tg:service" -> row
  const pending = new Map(); // state -> row
  return {
    oauth,
    pending,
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
  };
}

const KEYS = (async () => {
  const { deriveKeys } = await import("../tgcloud/lib/crypto.js");
  return deriveKeys(K1);
})();

const BUNDLE = { accessToken: "gho_live", refreshToken: "ghr_refresh", expiresIn: 28800, scope: "repo" };

await test("createPending: возвращает signed-state и пишет строку pending", async () => {
  const { createPending } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  const { state, signed } = await createPending(
    { dbq, keys: await KEYS },
    { tgId: 42, service: "github" },
  );
  assert.ok(state, "nonce есть");
  assert.match(signed, /\./, "signed = payload.sig");
  const row = dbq.pending.get(state);
  assert.ok(row, "pending-строка в БД");
  assert.equal(row.tgId, 42);
  assert.equal(row.service, "github");
});

await test("consumePending: валидный payload → {tgId, code}; pending удаляется", async () => {
  const { createPending, consumePending } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  const { signed } = await createPending({ dbq, keys: await KEYS }, { tgId: 42, service: "github" });
  // фронт строит payload: base64url(signed|code)
  const { base64urlEncode } = await import("../tgcloud/lib/crypto.js");
  const payload = base64urlEncode(`${signed}|abc123`);
  const out = await consumePending(
    { dbq, keys: await KEYS },
    { payload, initDataTgId: 42, service: "github" },
  );
  assert.equal(out.tgId, 42);
  assert.equal(out.code, "abc123");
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
    { tgId: 42, service: "github", bundle: BUNDLE, scope: "repo", accountLabel: "octocat" },
  );
  const row = dbq.oauth.get("42:github");
  assert.ok(row.enc.access.ct && row.enc.access.iv, "шифротекст на месте");
  assert.ok(!JSON.stringify(row).includes("gho_live"), "открытого токена в БД нет");
  const out = await mcpTokensForTask({ dbq, keys: await KEYS, fetch: async () => { throw new Error("no net"); } }, { tgId: 42 });
  assert.equal(out.github, "gho_live", "access расшифрован для задания");
  assert.equal(out.gmail, undefined, "неподключенный сервис не входит");
  assert.equal(row.accountLabel, "octocat");
  assert.equal(row.status, "ok");
});

await test("mcpTokensForTask: просроченный access → refresh вызван и сохранён", async () => {
  const { saveTokens, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens(
    { dbq, keys: await KEYS },
    { tgId: 7, service: "gmail", bundle: { ...BUNDLE, accessToken: "ya29_old", refreshToken: "1//0r", expiresIn: -1000 }, scope: "s", accountLabel: "me" },
  );
  let refreshCalls = 0;
  const fetchMock = async (url, init) => {
    if (String(url).includes("oauth2.googleapis.com/token")) {
      refreshCalls++;
      const p = new URLSearchParams(init.body);
      assert.equal(p.get("grant_type"), "refresh_token");
      return new Response(JSON.stringify({ access_token: "ya29_new", expires_in: 3600 }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const out = await mcpTokensForTask(
    { dbq, keys: await KEYS, fetch: fetchMock, clientIds: { gmail: { clientId: "c", clientSecret: "s" } } },
    { tgId: 7 },
  );
  assert.equal(refreshCalls, 1);
  assert.equal(out.gmail, "ya29_new");
  const row = dbq.oauth.get("7:gmail");
  assert.ok(row.expiresAt > Date.now(), "expiresAt обновлён");
});

await test("mcpTokensForTask: invalid_grant → сервис пропущен, status=needs_reauth", async () => {
  const { saveTokens, mcpTokensForTask } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens(
    { dbq, keys: await KEYS },
    { tgId: 8, service: "gmail", bundle: { ...BUNDLE, accessToken: "ya29_old", refreshToken: "1//0dead", expiresIn: -1000 }, scope: "s", accountLabel: "me" },
  );
  const fetchMock = async () =>
    new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  const out = await mcpTokensForTask(
    { dbq, keys: await KEYS, fetch: fetchMock, clientIds: { gmail: { clientId: "c", clientSecret: "s" } } },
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

await test("getAccessToken: расшифровывает access, без refresh-логики", async () => {
  const { saveTokens, getAccessToken } = await import("../tgcloud/lib/oauthStore.js");
  const dbq = fakeDbq();
  await saveTokens({ dbq, keys: await KEYS }, { tgId: 11, service: "github", bundle: BUNDLE, scope: "", accountLabel: "o" });
  assert.equal(await getAccessToken({ dbq, keys: await KEYS }, { tgId: 11, service: "github" }), "gho_live");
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
