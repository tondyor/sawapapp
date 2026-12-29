// Тестовый шим "sdk": db из sdk-db-шима + api/cache/fetch/EndpointError.
// Всё состояние живёт в globalThis.__SAWAP_SERVER_TEST__ (сбрасывается тестом).
import { db } from "./sdk-db.mjs";
export { db };

function S() {
  return (globalThis.__SAWAP_SERVER_TEST__ ??= {
    tables: new Map(),
    api: [],
    fetchCalls: [],
    cache: new Map(),
  });
}

// api.* — запись вызовов в state.api; успешный ответ как у платформы.
export const api = new Proxy({}, {
  get: (_, method) => async (...args) => {
    const s = S();
    s.api.push({ method: String(method), args });
    return { ok: true, message_id: 900000 + s.api.length };
  },
});

export const cache = {
  async get(key) { return S().cache.get(String(key)) ?? null; },
  async set(key, value) { S().cache.set(String(key), value); return true; },
  async delete(key) { return S().cache.delete(String(key)); },
  // add = set-if-absent (lock): true — захватили, false — уже занято.
  async add(key, value) {
    const s = S();
    const k = String(key);
    if (s.cache.has(k)) return false;
    s.cache.set(k, value);
    return true;
  },
};

export async function fetch(url, init = {}) {
  const s = S();
  s.fetchCalls.push({ url: String(url), init });
  await Promise.resolve();
  if (typeof s.fetchHandler === "function") return s.fetchHandler(String(url), init);
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    async text() { return "{}"; },
    async json() { return {}; },
  };
}

export const tasks = {
  async enqueue(name, input, options) { (S().tasks ??= []).push({ name, input, options }); },
  async send() { return { ok: true }; },
  async schedule() { return { ok: true }; },
};

export class EndpointError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = "EndpointError";
    this.code = opts?.code ?? null;
  }
}
