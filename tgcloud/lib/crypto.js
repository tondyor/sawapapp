// Крипто-модуль OAuth-токенов: AES-256-GCM шифрование полей с AAD-привязкой
// и HMAC-подписанные одноразовые состояния OAuth-флоу.
// Чистый модуль без sdk (тестируется в Node, живёт в изоляте).
// Ключ — 32 байта base64 (OAUTH_ENC_KEY из .env → secrets.js). Вывод рабочих
// ключей из мастер-ключа — HKDF с разными info: шифрование и подпись не делят
// один и тот же материал.
// AAD привязывает каждый шифротекст к пользователю и сервису
// (buildAad(tg, service, field) = "tg|service|field"): перенесённый в чужую
// строку или чужой сервис шифротекст не расшифровывается.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export function buildAad(tgId, service, field) {
  return `${tgId}|${service}|${field}`;
}

// --- base64url (без Buffer/btoa: живёт и в Node, и в изоляте) ---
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

function b64ToBytes(b64) {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
  const raw = atob(norm + pad);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function bytesToB64(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// --- HKDF: вывод aes/hmac ключей из мастер-ключа (через deriveBits —
// одинаковый путь в Node и в изоляте, без нюансов deriveKey→HMAC) ---
async function hkdfBits(rawKey, info) {
  const base = await subtle.importKey("raw", rawKey, "HKDF", false, ["deriveBits"]);
  return subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: te.encode("sawap-oauth-v1"),
      info: te.encode(info),
    },
    base,
    256,
  );
}

export async function deriveKeys(encKeyB64) {
  const raw = b64ToBytes(String(encKeyB64 ?? ""));
  if (raw.length !== 32) {
    throw new Error("OAUTH_ENC_KEY must be 32 bytes base64");
  }
  const aesBits = await hkdfBits(raw, "sawap-oauth-v1:aes");
  const hmacBits = await hkdfBits(raw, "sawap-oauth-v1:hmac");
  const aesKey = await subtle.importKey("raw", aesBits, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  const hmacKey = await subtle.importKey(
    "raw",
    hmacBits,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return { aesKey, hmacKey };
}

// --- AES-256-GCM шифрование поля ---
export async function encryptField(keys, aad, plaintext) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: te.encode(aad) },
    keys.aesKey,
    te.encode(String(plaintext ?? "")),
  );
  return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)) };
}

export async function decryptField(keys, aad, box) {
  try {
    const iv = b64ToBytes(String(box?.iv ?? ""));
    const ct = b64ToBytes(String(box?.ct ?? ""));
    const pt = await subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: te.encode(aad) },
      keys.aesKey,
      ct,
    );
    return td.decode(pt);
  } catch {
    // Чужой AAD/ключ, битый IV или шифротекст — всегда одна честная ошибка.
    throw new Error("decrypt: authentication failed");
  }
}

// --- HMAC-подписанные состояния (state OAuth-флоу) ---
function canonical(obj) {
  const keys = Object.keys(obj).sort();
  return JSON.stringify(Object.fromEntries(keys.map((k) => [k, obj[k]])));
}

export async function signState(keys, payload) {
  const body = base64urlEncode(canonical(payload));
  const sig = await subtle.sign("HMAC", keys.hmacKey, te.encode(body));
  return `${body}.${bytesToB64(new Uint8Array(sig))}`;
}

export async function verifyState(keys, signed, maxAgeMs = 600000) {
  const dot = String(signed ?? "").lastIndexOf(".");
  if (dot <= 0) return null;
  const body = signed.slice(0, dot);
  const sig = String(signed.slice(dot + 1));
  try {
    const sigBytes = b64ToBytes(sig);
    const ok = await subtle.verify(
      "HMAC",
      keys.hmacKey,
      sigBytes,
      te.encode(body),
    );
    if (!ok) return null;
    const payload = JSON.parse(base64urlDecode(body));
    if (
      typeof payload?.ts !== "number" ||
      Date.now() - payload.ts > maxAgeMs
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
