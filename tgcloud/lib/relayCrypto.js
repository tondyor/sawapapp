// Конверт шифрует и проверяет каждое сообщение, включая ответы /models.
// Только стандартные Web Crypto и TextEncoder; отсутствие закрывает отправку.
const enc = () => new TextEncoder();
const digits = "0123456789abcdef";
export const MAX_RELAY_PAYLOAD_BYTES = 20 * 1024 * 1024;
const MAX_BYTES = MAX_RELAY_PAYLOAD_BYTES;
function hex(bytes) {
  let out = "";
  const chunks = [];
  for (let i = 0; i < bytes.length; i++) {
    out += digits[bytes[i] >>> 4] + digits[bytes[i] & 15];
    if (out.length >= 8192) { chunks.push(out); out = ""; }
  }
  chunks.push(out);
  return chunks.join("");
}
function unhex(value) {
  if (typeof value !== "string" || value.length % 2 || value.length > (MAX_BYTES + 16) * 2 || !/^[0-9a-f]*$/.test(value)) throw new Error("relay: invalid envelope");
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function primitives() {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== "function" || typeof TextEncoder === "undefined" || typeof TextDecoder === "undefined")
    throw new Error("relay: crypto unavailable");
  return globalThis.crypto;
}
async function keyFor(secret) {
  if (!/^[0-9a-f]{64}$/.test(secret || "")) throw new Error("relay: invalid secret");
  const c = primitives();
  return c.subtle.importKey("raw", unhex(secret), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
const aad = (direction, path, id, ts, status) => enc().encode(`v1\n${direction}\nPOST\n${path}\n${id}\n${ts}${direction === "response" ? `\n${status}` : ""}`);
export async function sealRequest(secret, path, body) {
  if (path !== "/task" && path !== "/cancel") throw new Error("relay: invalid path");
  const c = primitives();
  const key = await keyFor(secret);
  const id = hex(c.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const iv = c.getRandomValues(new Uint8Array(12));
  const plain = enc().encode(JSON.stringify(body ?? {}));
  if (plain.length > MAX_BYTES) {
    const error = new Error("relay: request too large");
    error.code = "PAYLOAD_TOO_LARGE";
    throw error;
  }
  const data = await c.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad("request", path, id, ts), tagLength: 128 }, key, plain);
  return { v: 1, id, ts, iv: hex(iv), data: hex(new Uint8Array(data)) };
}
export async function openResponse(secret, path, request, status, envelope) {
  if (!envelope || envelope.v !== 1 || envelope.id !== request.id || envelope.ts !== request.ts || !/^[0-9a-f]{24}$/.test(envelope.iv || "") || typeof envelope.data !== "string" || envelope.data.length < 32 || envelope.data.length > (MAX_BYTES + 16) * 2) throw new Error("relay: invalid response");
  const key = await keyFor(secret);
  const data = await primitives().subtle.decrypt({ name: "AES-GCM", iv: unhex(envelope.iv), additionalData: aad("response", path, request.id, request.ts, status), tagLength: 128 }, key, unhex(envelope.data));
  return new TextDecoder("utf-8", { fatal: true }).decode(data);
}
