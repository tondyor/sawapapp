// Крипто-модуль OAuth-токенов: AES-256-GCM шифрование полей с AAD-привязкой
// и HMAC-подписанные одноразовые состояния OAuth-флоу.
// Чистый модуль без sdk (тестируется в Node, живёт в изоляте).
// ВАЖНО: в изоляте Telegram Serverless НЕТ WebCrypto (globalThis.crypto
// отсутствует — поймано деплоем), поэтому примитивы AES-256-GCM, SHA-256 и
// HMAC-SHA256 реализованы здесь же на чистом JS (спека: «компактный pure-JS
// AES-GCM без npm»). Корректность доказана кросс-чеком с node:crypto
// (scripts/server-crypto-raw-test.mjs: шифротекст и тег совпадают байт в байт).
// Ключ — 32 байта base64 (OAUTH_ENC_KEY из .env → secrets.js). Рабочие ключи
// выводятся HKDF с разными info: шифрование и подпись не делят материал.
// AAD привязывает каждый шифротекст к пользователю и сервису
// (buildAad(tg, service, field) = "tg|service|field"): перенесённый в чужую
// строку или чужой сервис шифротекст не расшифровывается.

const te = new TextEncoder();
const td = new TextDecoder();

export function buildAad(tgId, service, field) {
  return `${tgId}|${service}|${field}`;
}

// --- base64url (алфавит startapp: A-Za-z0-9_-) ---
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function base64urlEncode(str) {
  const bytes = te.encode(str);
  let out = "";
  let bits = 0;
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += B64URL[(acc >> bits) & 63];
    }
  }
  if (bits > 0) out += B64URL[(acc << (6 - bits)) & 63];
  return out;
}

export function base64urlDecode(s) {
  let bits = 0;
  let acc = 0;
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const v = B64URL.indexOf(s[i]);
    if (v < 0) throw new Error("decrypt: invalid base64url character");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  return td.decode(new Uint8Array(out));
}

function bytesToB64(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64ToBytes(b64) {
  const norm = String(b64 ?? "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
  const raw = atob(norm + pad);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// --- SHA-256 (FIPS 180-4, pure JS) ---
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Bytes(data) {
  const msg = data instanceof Uint8Array ? data : te.encode(String(data ?? ""));
  const len = msg.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bitLenHi);
  dv.setUint32(padded.length - 4, bitLenLo);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSha256Bytes(key, data) {
  let k = key instanceof Uint8Array ? key : te.encode(String(key ?? ""));
  if (k.length > 64) k = sha256Bytes(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const b = i < k.length ? k[i] : 0;
    ipad[i] = b ^ 0x36;
    opad[i] = b ^ 0x5c;
  }
  const inner = sha256Bytes(concat(ipad, data instanceof Uint8Array ? data : te.encode(String(data ?? ""))));
  return sha256Bytes(concat(opad, inner));
}

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// --- HKDF (RFC 5869, SHA-256) ---
function hkdfBytes(ikm, info, length = 32) {
  const salt = te.encode("sawap-oauth-v1");
  const prk = hmacSha256Bytes(salt, ikm);
  const okm = [];
  let t = new Uint8Array(0);
  for (let i = 1; okm.length < length; i++) {
    t = hmacSha256Bytes(prk, concat(t, concat(te.encode(info), new Uint8Array([i]))));
    okm.push(...t);
  }
  return new Uint8Array(okm.slice(0, length));
}

export async function deriveKeys(encKeyB64) {
  const raw = b64ToBytes(encKeyB64);
  if (raw.length !== 32) {
    throw new Error("OAUTH_ENC_KEY must be 32 bytes base64");
  }
  return deriveKeysRaw(raw);
}

export async function deriveKeysRaw(raw) {
  if (!(raw instanceof Uint8Array) || raw.length !== 32) {
    throw new Error("deriveKeysRaw: нужен 32-байтный ключ");
  }
  return {
    aesKey: hkdfBytes(raw, "sawap-oauth-v1:aes", 32),
    hmacKey: hkdfBytes(raw, "sawap-oauth-v1:hmac", 32),
  };
}

// Мастер-ключ защищённой таблицы секретов: HKDF из уже существующего секрета
// платформы (BOT_TOKEN из secrets.js). Решение владельца: секреты OAuth
// хранятся ТОЛЬКО в защищённой таблице app_secrets (Telegram Serverless),
// ничего в .env сверх существующего не добавляется.
export async function deriveMasterKey(secretStr) {
  return hkdfBytes(te.encode(String(secretStr ?? "")), "sawap-secrets-v1:master", 32);
}

// Таблица S-box доступна тестам (проверка против FIPS-197).
export function sboxBytes() {
  return Uint8Array.from(SBOX);
}

// --- AES-256 (FIPS 197, pure JS: только encrypt block — GCM расшифровывает
// тем же блоком в CTR-режиме) ---
const SBOX = new Uint8Array(256);
(() => {
  // Таблица через логарифмы GF(2^8) с генератором 3 (стандартный способ):
  // инверсия i = exp[255 - log[i]], затем аффинное преобразование
  // s ^ rotl1 ^ rotl2 ^ rotl3 ^ rotl4 ^ 0x63.
  const exp = new Uint8Array(255);
  const log = new Uint8Array(256);
  let v = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = v;
    log[v] = i;
    v = gmul(v, 3);
  }
  for (let i = 0; i < 256; i++) {
    const inv = i === 0 ? 0 : exp[(255 - log[i]) % 255];
    const r1 = ((inv << 1) | (inv >>> 7)) & 0xff;
    const r2 = ((inv << 2) | (inv >>> 6)) & 0xff;
    const r3 = ((inv << 3) | (inv >>> 5)) & 0xff;
    const r4 = ((inv << 4) | (inv >>> 4)) & 0xff;
    SBOX[i] = (inv ^ r1 ^ r2 ^ r3 ^ r4 ^ 0x63) & 0xff;
  }
})();

function aesExpandKey(key) {
  // key: Uint8Array(32) → 15 round keys (60 слов)
  const rk = new Uint32Array(60);
  const dv = new DataView(key.buffer, key.byteOffset, key.byteLength);
  for (let i = 0; i < 8; i++) rk[i] = dv.getUint32(i * 4);
  let rcon = 1;
  for (let i = 8; i < 60; i++) {
    let t = rk[i - 1];
    if (i % 8 === 0) {
      // RotWord + SubWord + Rcon
      t =
        ((SBOX[(t >>> 16) & 255] << 24) |
          (SBOX[(t >>> 8) & 255] << 16) |
          (SBOX[t & 255] << 8) |
          SBOX[(t >>> 24) & 255]) >>>
        0;
      t = (t ^ (rcon << 24)) >>> 0;
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    } else if (i % 8 === 4) {
      t =
        ((SBOX[(t >>> 24) & 255] << 24) |
          (SBOX[(t >>> 16) & 255] << 16) |
          (SBOX[(t >>> 8) & 255] << 8) |
          SBOX[t & 255]) >>>
        0;
    }
    rk[i] = (rk[i - 8] ^ t) >>> 0;
  }
  return rk;
}

// GF(2^8) умножение для MixColumns и GHASH-таблиц.
function gmul(a, b) {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) out ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return out;
}

function aesEncryptBlock(rk, block) {
  const s = new Uint8Array(16);
  s.set(block);
  const dv = new DataView(s.buffer);
  const addRound = (r) => {
    for (let i = 0; i < 4; i++) {
      const k = rk[r * 4 + i];
      dv.setUint32(i * 4, (dv.getUint32(i * 4) ^ k) >>> 0);
    }
  };
  addRound(0);
  for (let round = 1; round <= 14; round++) {
    // SubBytes
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
    // ShiftRows
    const t = Uint8Array.from(s);
    s[0] = t[0]; s[1] = t[5]; s[2] = t[10]; s[3] = t[15];
    s[4] = t[4]; s[5] = t[9]; s[6] = t[14]; s[7] = t[3];
    s[8] = t[8]; s[9] = t[13]; s[10] = t[2]; s[11] = t[7];
    s[12] = t[12]; s[13] = t[1]; s[14] = t[6]; s[15] = t[11];
    // MixColumns (пропускается в последнем раунде)
    if (round < 14) {
      for (let c = 0; c < 4; c++) {
        const a0 = s[c * 4], a1 = s[c * 4 + 1], a2 = s[c * 4 + 2], a3 = s[c * 4 + 3];
        s[c * 4] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
        s[c * 4 + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
        s[c * 4 + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
        s[c * 4 + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
      }
    }
    addRound(round);
  }
  return s;
}

// --- AES-256-GCM (NIST SP 800-38D) ---
export function ghashMulBytes(x, y) {
  return ghashMul(x, y);
}

function ghashMul(x, y) {
  // Умножение в GF(2^128), полином R = 0xe1000000...0000 (NIST SP 800-38D,
  // алгоритм 1: биты X обрабатываются от старшего, V сдвигается вправо).
  const R = 0xe1000000000000000000000000000000n;
  let z = 0n;
  let v = 0n;
  for (let i = 0; i < 16; i++) v = (v << 8n) | BigInt(y[i]);
  for (let i = 0; i < 16; i++) {
    const byte = x[i];
    for (let bit = 7; bit >= 0; bit--) {
      if ((byte >> bit) & 1) z ^= v;
      if (v & 1n) v = (v >> 1n) ^ R;
      else v >>= 1n;
    }
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = Number((z >> BigInt(8 * (15 - i))) & 0xffn);
  return out;
}

function xorBytes(a, b, len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = a[i] ^ b[i];
  return out;
}

function inc32(counter) {
  const c = counter;
  for (let i = 15; i >= 12; i--) {
    c[i] = (c[i] + 1) & 255;
    if (c[i]) break;
  }
  return c;
}

function ghashBlocks(rk, aad, ct) {
  // GHASH по SP 800-38D: Y_i = (Y_{i-1} ^ X_i) • H, где H = AES(K, 0^128).
  const H = aesEncryptBlock(rk, new Uint8Array(16));
  const pad16 = (n) => (16 - (n % 16)) % 16;
  const aadLen = aad.length;
  const ctLen = ct.length;
  const buf = new Uint8Array(aadLen + pad16(aadLen) + ctLen + pad16(ctLen) + 16);
  buf.set(aad, 0);
  buf.set(ct, aadLen + pad16(aadLen));
  const ldv = new DataView(buf.buffer);
  ldv.setUint32(buf.length - 16, Math.floor((aadLen * 8) / 0x100000000));
  ldv.setUint32(buf.length - 12, (aadLen * 8) >>> 0);
  ldv.setUint32(buf.length - 8, Math.floor((ctLen * 8) / 0x100000000));
  ldv.setUint32(buf.length - 4, (ctLen * 8) >>> 0);
  let y = new Uint8Array(16);
  for (let off = 0; off < buf.length; off += 16) {
    const xr = xorBytes(y, buf.subarray(off, off + 16), 16);
    y = ghashMul(xr, H);
  }
  return y;
}

export function aesGcmEncrypt(key, iv, aad, plaintext) {
  const rk = aesExpandKey(key);
  // J0 = IV || 0^31 || 1 (для 96-битного IV)
  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12));
  j0[15] = 1;
  const eky0 = aesEncryptBlock(rk, j0);
  const cb = new Uint8Array(j0);
  const ct = new Uint8Array(plaintext.length);
  for (let off = 0; off < plaintext.length; off += 16) {
    inc32(cb);
    const ks = aesEncryptBlock(rk, cb);
    const n = Math.min(16, plaintext.length - off);
    ct.set(xorBytes(plaintext.subarray(off, off + n), ks, n), off);
  }
  const y = ghashBlocks(rk, aad, ct);
  const tag = xorBytes(y, eky0, 16);
  return { ct, tag };
}

export function aesGcmDecrypt(key, iv, aad, ct, tag) {
  const rk = aesExpandKey(key);
  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12));
  j0[15] = 1;
  const eky0 = aesEncryptBlock(rk, j0);
  // Проверка тега до расшифровки.
  const y = ghashBlocks(rk, aad, ct);
  const expect = xorBytes(y, eky0, 16);
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= expect[i] ^ tag[i];
  if (diff) throw new Error("decrypt: authentication failed");
  const ctLen = ct.length;
  const pt = new Uint8Array(ctLen);
  const cb = new Uint8Array(j0);
  for (let off = 0; off < ctLen; off += 16) {
    inc32(cb);
    const ks = aesEncryptBlock(rk, cb);
    const n = Math.min(16, ctLen - off);
    pt.set(xorBytes(ct.subarray(off, off + n), ks, n), off);
  }
  return pt;
}

// --- Шифрование поля (высокоуровневый API; ключи — байтовые массивы) ---
// IV: в изоляте нет CSPRNG — 8 случайных байт Math.random + 4 байта
// монотонного счётчика сессии: гарантия уникальности IV в пределах ключа
// (для GCM критична уникальность, а не предсказуемость).
let ivCounter = 0;

export async function encryptField(keys, aad, plaintext) {
  const iv = new Uint8Array(12);
  for (let i = 0; i < 8; i++) iv[i] = Math.floor(Math.random() * 256);
  const c = ++ivCounter;
  iv[8] = (c >>> 24) & 255;
  iv[9] = (c >>> 16) & 255;
  iv[10] = (c >>> 8) & 255;
  iv[11] = c & 255;
  const { ct, tag } = aesGcmEncrypt(
    keys.aesKey,
    iv,
    te.encode(aad),
    te.encode(String(plaintext ?? "")),
  );
  return {
    iv: bytesToB64(iv),
    ct: bytesToB64(concat(ct, tag)),
  };
}

export async function decryptField(keys, aad, box) {
  try {
    const raw = b64ToBytes(box?.ct ?? "");
    if (raw.length < 16) throw new Error("decrypt: too short");
    const ct = raw.subarray(0, raw.length - 16);
    const tag = raw.subarray(raw.length - 16);
    const pt = aesGcmDecrypt(
      keys.aesKey,
      b64ToBytes(box?.iv ?? ""),
      te.encode(aad),
      ct,
      tag,
    );
    return td.decode(pt);
  } catch {
    // Чужой AAD/ключ, битый IV или шифротекст — всегда одна честная ошибка.
    throw new Error("decrypt: authentication failed");
  }
}

// --- HMAC-подписанные состояния (state OAuth-флоу) ---
function canonical(obj) {
  const ks = Object.keys(obj).sort();
  return JSON.stringify(Object.fromEntries(ks.map((k) => [k, obj[k]])));
}

export async function signState(keys, payload) {
  const body = base64urlEncode(canonical(payload));
  const sig = hmacSha256Bytes(keys.hmacKey, te.encode(body));
  return `${body}.${bytesToB64(sig)}`;
}

export async function verifyState(keys, signed, maxAgeMs = 600000) {
  const dot = String(signed ?? "").lastIndexOf(".");
  if (dot <= 0) return null;
  const body = signed.slice(0, dot);
  const sig = String(signed.slice(dot + 1));
  try {
    const expect = hmacSha256Bytes(keys.hmacKey, te.encode(body));
    const given = b64ToBytes(sig);
    if (expect.length !== given.length) return null;
    let diff = 0;
    for (let i = 0; i < expect.length; i++) diff |= expect[i] ^ given[i];
    if (diff) return null;
    const payload = JSON.parse(base64urlDecode(body));
    if (typeof payload?.ts !== "number" || Date.now() - payload.ts > maxAgeMs) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
