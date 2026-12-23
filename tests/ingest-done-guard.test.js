// phoneIngest (INGEST_MODULE) — защита финалов:
// 1) done с чужим (устаревшим) nonce не перезаписывает llmCtx актуальной попытки;
// 2) done по уже завершённому ходу (done/error/stopped) не трогает строку;
// 3) done с совпадающим nonce — записывает stage result_ready (sanity).
// Тестируется РЕАЛЬНЫЙ текст модуля из phone/agent.mjs: он отправляется
// телефоном на сервер и исполняется там; подменяем только "sdk" на шим.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { INGEST_MODULE } = await import("../phone/agent.mjs");

const SHIM = `
const S = () => (globalThis.__SAWAP_SDK_TEST ??= { tables: new Map(), api: [] });
function rowsOf(name) { const s = S(); if (!s.tables.has(name)) s.tables.set(name, []); return s.tables.get(name); }
function matchEq(row, cond) {
  if (!cond) return true;
  if (Array.isArray(cond)) return cond.every((c) => matchEq(row, c));
  if (cond && cond.op === "eq") return String(row[cond.col] ?? "") === String(cond.val ?? "");
  return true;
}
export const api = new Proxy({}, { get: (_, m) => async (...a) => { S().api.push({ method: String(m), args: a }); return true; } });
export const db = {
  select() {
    return { from(t) {
      return {
        where(c) { const rows = rowsOf(t.__name).filter((r) => matchEq(r, c)); return { get: async () => rows[0] ?? null, all: async () => rows, run: async () => {} }; },
        get: async () => rowsOf(t.__name)[0] ?? null,
        all: async () => rowsOf(t.__name),
      };
    } };
  },
  update(t) {
    return { set(patch) {
      return { where(c) {
        return { run: async () => { for (const r of rowsOf(t.__name)) if (matchEq(r, c)) Object.assign(r, patch); } };
      } };
    } };
  },
  // RELAY_LAST_SEEN/туннель/состояние: phoneIngest с v39 пишет живость
  // upsert'ом в settings до любых ранних возвратов.
  insert(t) {
    let vals = null, conf = null;
    return {
      values(v) { vals = v; return this; },
      onConflictDoUpdate({ target, set }) { conf = { prop: target?.name ?? target, set }; return this; },
      async run() {
        const rows = rowsOf(t.__name);
        const list = Array.isArray(vals) ? vals : [vals];
        for (const v of list) {
          const ex = rows.find((r) => String(r[conf.prop] ?? "") === String(v[conf.prop] ?? ""));
          if (ex) Object.assign(ex, conf.set);
          else rows.push({ ...v });
        }
      },
    };
  },
};
export function eq(col, val) { return { op: "eq", col, val }; }
export function table(name, cols) { const t = { __name: name }; for (const [k, v] of Object.entries(cols || {})) t[k] = v && typeof v === "object" && "name" in v ? v.name : k; return t; }
const col = (n) => { const c = { name: n }; c.primaryKey = () => c; c.default = () => c; c.mode = () => c; return c; };
export const text = col;
export const integer = col;
export const json = col;
`;

async function loadModule() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sawap-ingest-"));
  const mod = INGEST_MODULE.replaceAll('from "sdk/db"', 'from "./sdk-db.mjs"').replaceAll('from "sdk"', 'from "./sdk.mjs"');
  fs.writeFileSync(path.join(dir, "sdk.mjs"), SHIM);
  fs.writeFileSync(path.join(dir, "sdk-db.mjs"), 'export { eq, table, text, integer, json } from "./sdk.mjs";\n');
  fs.writeFileSync(path.join(dir, "ingest.mjs"), mod);
  try {
    return await import(pathToFileURL(path.join(dir, "ingest.mjs")).href);
  } finally {
    // модуль уже загружен в кэш ESM — очистка каталога безопасна
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const T = "a-test-turn-1";
function seedTurn(llmCtx, status = "generating") {
  globalThis.__SAWAP_SDK_TEST = { tables: new Map(), api: [] };
  globalThis.__SAWAP_SDK_TEST.tables.set("turns", [
    {
      turn_id: T,
      turnId: T,
      status,
      answer_text: "",
      answerText: "",
      llm_ctx: llmCtx,
      llmCtx,
      updated_at: 111,
      updatedAt: 111,
    },
  ]);
}
const turnRow = () => globalThis.__SAWAP_SDK_TEST.tables.get("turns")[0];

test("done с чужим nonce не перезаписывает llmCtx актуальной попытки", async () => {
  const m = await loadModule();
  seedTurn({ nonce: "new1", kind: "chat" });
  const r = await m.default({ turnId: T, nonce: "old0", kind: "chat", done: true, result: null, error: "fetch failed" });
  assert.equal(r.skip, "nonce");
  assert.equal(turnRow().llmCtx.stage, undefined);
  assert.equal(turnRow().llmCtx.resultError, undefined);
  assert.equal(turnRow().updatedAt, 111);
});

test("done по завершённому ходу не трогает строку", async () => {
  const m = await loadModule();
  seedTurn({ nonce: "n1", kind: "chat", stage: "advancing" }, "error");
  const before = JSON.stringify(turnRow());
  const r = await m.default({ turnId: T, nonce: "n1", kind: "chat", done: true, result: null, error: "late" });
  assert.equal(r.skip, "closed");
  assert.equal(JSON.stringify(turnRow()), before);
});

test("done с совпадающим nonce пишет stage result_ready (sanity)", async () => {
  const m = await loadModule();
  seedTurn({ nonce: "n1", kind: "chat" });
  const r = await m.default({ turnId: T, nonce: "n1", kind: "chat", done: true, result: { content: "ок" }, error: null });
  assert.equal(r.ok, true);
  assert.equal(turnRow().llmCtx.stage, "result_ready");
  assert.deepEqual(turnRow().llmCtx.result, { content: "ок" });
});
