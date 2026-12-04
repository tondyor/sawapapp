// Кросс-чек pure-JS примитивов crypto.js против node:crypto:
// изолят платформы НЕ даёт WebCrypto, поэтому AES-256-GCM/SHA-256/HMAC
// считаются своей реализацией — совпадение с node:crypto доказывает
// корректность. Запуск: node scripts/server-crypto-raw-test.mjs
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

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

const C = await import("../tgcloud/lib/crypto.js");

await test("sha256: вектор 'abc'", async () => {
  const out = C.sha256Bytes(new TextEncoder().encode("abc"));
  const hex = Buffer.from(out).toString("hex");
  assert.equal(
    hex,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

await test("SBOX: первые байты совпадают с FIPS-197", async () => {
  const expected = [0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5];
  const sbox = C.sboxBytes();
  for (let i = 0; i < expected.length; i++) {
    assert.equal(sbox[i], expected[i], `SBOX[${i}]`);
  }
});

await test("deriveMasterKey: детерминированный 32-байтный вывод из секрета", async () => {
  const a = await C.deriveMasterKey("bot-token-abc");
  const b = await C.deriveMasterKey("bot-token-abc");
  const c = await C.deriveMasterKey("другой-токен");
  assert.equal(a.length, 32);
  assert.equal(Buffer.from(a).toString("hex"), Buffer.from(b).toString("hex"));
  assert.notEqual(Buffer.from(a).toString("hex"), Buffer.from(c).toString("hex"));
});

await test("deriveKeysRaw: ключи из байтов мастера, roundtrip работает", async () => {
  const master = await C.deriveMasterKey("bot-token-abc");
  const keys = await C.deriveKeysRaw(master);
  const box = await C.encryptField(keys, "1|github|access", "gho_x");
  assert.equal(await C.decryptField(keys, "1|github|access", box), "gho_x");
});

await test("appSecret roundtrip: шифрованный блоб через фейк dbq", async () => {
  const { deriveMasterKey } = await import("../tgcloud/lib/crypto.js");
  const store = await import("../tgcloud/lib/secretsStore.js");
  const mem = new Map();
  const dbq = {
    async getAppSecret(k) { return mem.get(k) ?? null; },
    async upsertAppSecret(row) { mem.set(row.key, { ...row }); },
    async deleteAppSecret(k) { mem.delete(k); },
  };
  const keys = await store.secretsKeys("bot-token-abc");
  await store.saveAppSecret({ dbq, keys }, { key: "github", data: { clientId: "Iv1.x", clientSecret: "sec", slug: "acme" } });
  const raw = mem.get("github");
  assert.ok(!JSON.stringify(raw).includes("sec"), "открытого секрета в таблице нет");
  const back = await store.loadAppSecret({ dbq, keys }, { key: "github" });
  assert.equal(back.clientSecret, "sec");
  assert.equal(back.slug, "acme");
  // Чужой мастер-ключ не расшифровывает: честный null (не секрет).
  const wrong = await store.secretsKeys("другой-токен");
  const wrongOut = await store.loadAppSecret({ dbq, keys: wrong }, { key: "github" });
  assert.equal(wrongOut, null);
  // Удаление
  await store.deleteAppSecret({ dbq }, { key: "github" });
  assert.equal(mem.get("github"), undefined);
});

await test("hmacSha256: RFC 4231 case 2", async () => {
  const out = C.hmacSha256Bytes(
    new TextEncoder().encode("Jefe"),
    new TextEncoder().encode("what do ya want for nothing?"),
  );
  assert.equal(
    Buffer.from(out).toString("hex"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  );
});

await test("aesGcmEncrypt/Decrypt: шифротекст совпадает с node:crypto (random x5)", async () => {
  for (let i = 0; i < 5; i++) {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const aad = randomBytes(i * 7);
    const pt = randomBytes(16 + i * 33);
    const expected = (() => {
      const c = createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(aad);
      const ct = Buffer.concat([c.update(pt), c.final()]);
      return { ct, tag: c.getAuthTag() };
    })();
    const mine = C.aesGcmEncrypt(key, iv, aad, pt);
    assert.equal(
      Buffer.from(mine.ct).toString("hex"),
      expected.ct.toString("hex"),
      "ciphertext",
    );
    assert.equal(
      Buffer.from(mine.tag).toString("hex"),
      expected.tag.toString("hex"),
      "tag",
    );
    // Обратное: node шифрует — pure-JS расшифровывает и проверяет тег.
    const back = C.aesGcmDecrypt(key, iv, aad, expected.ct, expected.tag);
    assert.equal(Buffer.from(back).toString(), pt.toString());
  }
});

await test("aesGcmDecrypt: чужой тег/AAD бросает", async () => {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const { ct, tag } = C.aesGcmEncrypt(key, iv, new Uint8Array([1]), new TextEncoder().encode("x"));
  assert.throws(() =>
    C.aesGcmDecrypt(key, iv, new Uint8Array([2]), ct, tag),
  );
  assert.throws(() =>
    C.aesGcmDecrypt(key, iv, new Uint8Array([1]), ct, new Uint8Array(16)),
  );
});

await test("encryptField/decryptField работают без WebCrypto (серии по 200+ байт)", async () => {
  const keys = await C.deriveKeys(
    "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY",
  );
  const long = "gho_" + "x".repeat(300);
  const box = await C.encryptField(keys, "42|github|access", long);
  assert.equal(await C.decryptField(keys, "42|github|access", box), long);
});

await test("signState/verifyState работают без WebCrypto", async () => {
  const keys = await C.deriveKeys(
    "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY",
  );
  const payload = { tg: 42, service: "gmail", nonce: "abc", ts: Date.now() };
  const signed = await C.signState(keys, payload);
  assert.deepEqual(await C.verifyState(keys, signed), payload);
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
