// Песочница для загрузки РЕАЛЬНЫХ серверных модулей tgcloud в тестах:
// копирует tgcloud/**/*.js во временную папку и переписывает bare-импорты
// "sdk"/"sdk/db" на тестовые шимы (tests/helpers/sdk-shim.mjs / sdk-db-shim.mjs).
// Секреты подменяются заглушкой: BOT_TOKEN = "test-bot-token".
// Состояние БД живёт в globalThis.__SAWAP_SERVER_TEST__ (см. reset()).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequestAuthorizer } from "../../phone/agent.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const SRC_TGCLOUD = path.join(REPO, "tgcloud");

export function reset(initialTables = {}) {
  const state = {
    tables: new Map(),
    api: [],
    fetchCalls: [],
    cache: new Map(),
    fetchHandler: null,
  };
  for (const [name, rows] of Object.entries(initialTables)) {
    state.tables.set(name, structuredClone(rows));
  }
  const authorize = createRequestAuthorizer();
  state.fetchHandler = async (url, init) => {
    const route = new URL(url).pathname;
    const result = authorize({ relaySecret: "a".repeat(64) }, init.method, route, Buffer.from(init.body || ""));
    if (!result) return { ok: false, status: 403, async text() { return ""; } };
    state.fetchCalls.at(-1).decryptedBody = JSON.parse(result.body.toString("utf8"));
    const body = result.encryptResponse(200, Buffer.from(JSON.stringify({ ok: true, accepted: true })));
    return { ok: true, status: 200, async text() { return body; } };
  };
  globalThis.__SAWAP_SERVER_TEST__ = state;
  return state;
}

export function getState() {
  return globalThis.__SAWAP_SERVER_TEST__;
}

export function rowsOf(state, name) {
  return state.tables.get(name) ?? [];
}

export function push(state, name, row) {
  if (!state.tables.has(name)) state.tables.set(name, []);
  state.tables.get(name).push(structuredClone(row));
}

export function apiCalls(state, method) {
  return state.api.filter((c) => c.method === method);
}

export function fetchCalls(state, urlSuffix) {
  return state.fetchCalls.filter((c) => c.url.endsWith(urlSuffix));
}

export async function createSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sawap-tgcloud-"));
  const tgDir = path.join(root, "tgcloud");
  copyTree(SRC_TGCLOUD, tgDir);
  // В песочнице шимы живут под именами sdk.mjs / sdk-db.mjs — ровно те,
  // на которые rewriteImports переписывает bare-импорты исходников.
  fs.copyFileSync(path.join(HERE, "sdk-shim.mjs"), path.join(root, "sdk.mjs"));
  fs.copyFileSync(
    path.join(HERE, "sdk-db-shim.mjs"),
    path.join(root, "sdk-db.mjs"),
  );
  // Секреты — заглушка (в проде их генерирует scripts/deploy.mjs из .env).
  fs.writeFileSync(
    path.join(tgDir, "lib", "secrets.js"),
    'export const BOT_TOKEN = "test-bot-token";\nexport const RELAY_SECRET = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n',
  );
  rewriteImports(root);
  return {
    import(relPath) {
      return import(pathToFileURL(path.join(tgDir, relPath)).href);
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile() && entry.name.endsWith(".js") && entry.name !== "secrets.js") {
      fs.copyFileSync(s, d);
    }
  }
}

function rewriteImports(root) {
  const sdkUrl = pathToFileURL(path.join(root, "sdk.mjs")).href;
  const dbUrl = pathToFileURL(path.join(root, "sdk-db.mjs")).href;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!entry.name.endsWith(".js")) continue;
      const code = fs.readFileSync(p, "utf8");
      const next = code
        .replace(/from\s+["']sdk\/db["']/g, `from "${dbUrl}"`)
        .replace(/from\s+["']sdk["']/g, `from "${sdkUrl}"`);
      if (next !== code) fs.writeFileSync(p, next);
    }
  };
  walk(root);
}
