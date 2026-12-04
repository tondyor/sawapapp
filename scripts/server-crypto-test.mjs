// Тесты крипто-модуля OAuth (tgcloud/lib/crypto.js). Запуск: npm run test:server
// Чистые функции без sdk: WebCrypto из глобала (Node >= 19 и изолят платформы).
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

const K1 = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY"; // 32 байта base64 ("0123456789abcdef...")
const K2 = "ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA"; // другой 32-байтный ключ

const enc = (s) => new TextEncoder().encode(s).length;
// Проверим, что K1 действительно 32 байта в base64
assert.equal(
  Buffer.from(K1, "base64").length,
  32,
  "тестовый ключ K1 должен быть 32 байта",
);

await test("deriveKeys: принимает 32B base64, даёт aesKey+hmacKey", async () => {
  const { deriveKeys } = await import("../tgcloud/lib/crypto.js");
  const keys = await deriveKeys(K1);
  assert.ok(keys.aesKey, "aesKey отсутствует");
  assert.ok(keys.hmacKey, "hmacKey отсутствует");
});

await test("deriveKeys: короткий ключ отбрасывается", async () => {
  const { deriveKeys } = await import("../tgcloud/lib/crypto.js");
  await assert.rejects(() => deriveKeys("c2hvcnQ="));
});

await test("encryptField→decryptField: roundtrip", async () => {
  const { deriveKeys, encryptField, decryptField } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const keys = await deriveKeys(K1);
  const box = await encryptField(keys, "42|github|access", "gho_secretvalue");
  assert.ok(box.iv && box.ct, "нет iv/ct");
  const pt = await decryptField(keys, "42|github|access", box);
  assert.equal(pt, "gho_secretvalue");
});

await test("encryptField: два вызова дают разные IV", async () => {
  const { deriveKeys, encryptField } = await import("../tgcloud/lib/crypto.js");
  const keys = await deriveKeys(K1);
  const a = await encryptField(keys, "42|github|access", "same");
  const b = await encryptField(keys, "42|github|access", "same");
  assert.notEqual(a.iv, b.iv, "IV должен быть случайным на запись");
  assert.notEqual(a.ct, b.ct, "шифротекст при том же тексте обязан отличаться");
});

await test("decryptField: чужой AAD бросает", async () => {
  const { deriveKeys, encryptField, decryptField } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const keys = await deriveKeys(K1);
  const box = await encryptField(keys, "42|github|access", "secret");
  await assert.rejects(
    () => decryptField(keys, "43|github|access", box),
    /decrypt/,
  );
});

await test("decryptField: чужой ключ бросает", async () => {
  const { deriveKeys, encryptField, decryptField } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const k1 = await deriveKeys(K1);
  const k2 = await deriveKeys(K2);
  const box = await encryptField(k1, "42|github|access", "secret");
  await assert.rejects(() => decryptField(k2, "42|github|access", box), /decrypt/);
});

await test("buildAad: единый формат tg|service|field", async () => {
  const { buildAad } = await import("../tgcloud/lib/crypto.js");
  assert.equal(buildAad(42, "gmail", "refresh"), "42|gmail|refresh");
});

await test("signState→verifyState: валидный state возвращается", async () => {
  const { deriveKeys, signState, verifyState } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const keys = await deriveKeys(K1);
  const payload = { tg: 42, service: "github", nonce: "abcd1234", ts: Date.now() };
  const signed = await signState(keys, payload);
  assert.match(signed, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, "формат payload.sig");
  const back = await verifyState(keys, signed);
  assert.deepEqual(back, payload);
});

await test("verifyState: подделанное тело → null", async () => {
  const { deriveKeys, signState, verifyState, base64urlEncode } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const keys = await deriveKeys(K1);
  const signed = await signState(keys, {
    tg: 42,
    service: "github",
    nonce: "n1",
    ts: Date.now(),
  });
  const [, sig] = signed.split(".");
  const forged = `${base64urlEncode(
    JSON.stringify({ tg: 43, service: "github", nonce: "n1", ts: Date.now() }),
  )}.${sig}`;
  assert.equal(await verifyState(keys, forged), null);
});

await test("verifyState: подпись от другого ключа → null", async () => {
  const { deriveKeys, signState, verifyState } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const k1 = await deriveKeys(K1);
  const k2 = await deriveKeys(K2);
  const signed = await signState(k1, {
    tg: 42,
    service: "gmail",
    nonce: "n2",
    ts: Date.now(),
  });
  assert.equal(await verifyState(k2, signed), null);
});

await test("verifyState: просрочка → null", async () => {
  const { deriveKeys, signState, verifyState } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const keys = await deriveKeys(K1);
  const signed = await signState(keys, {
    tg: 42,
    service: "github",
    nonce: "n3",
    ts: Date.now() - 700000, // старше 10 минут
  });
  assert.equal(await verifyState(keys, signed, 600000), null);
});

await test("base64url: encode/decode симметричны, алфавит без +/", async () => {
  const { base64urlEncode, base64urlDecode } = await import(
    "../tgcloud/lib/crypto.js"
  );
  const src = "a+b/c=d?еты$gho_ABCDEF0123456789";
  const enc2 = base64urlEncode(src);
  assert.doesNotMatch(enc2, /[+/=]/, "алфавит base64url");
  assert.equal(base64urlDecode(enc2), src);
});

console.log(ok.length ? "ok   - " + ok.join("\nok   - ") : "");
if (fail.length) {
  console.error("FAIL:\n" + fail.join("\n"));
  process.exit(1);
}
console.log(`Все ${ok.length} тестов прошли`);
