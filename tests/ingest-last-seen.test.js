// phoneIngest (INGEST_MODULE) — живость релея и слитый heartbeat (Этап A4+B):
// каждое обращение phoneIngest обязано обновлять RELAY_LAST_SEEN на сервере —
// ДО любых ранних возвратов (checkpoint/summary/portrait/no_turn/stopped/ask/
// nonce/kind/done/stream). Тогда квота manage/run на heartbeat не закрывает
// живые ходы. Плюс: модуль принимает tunnel/state из слитого heartbeat и
// пишет PHONE_TUNNEL_OK / PHONE_STATE / PHONE_STATE_AT.
// Тестируется РЕАЛЬНЫЙ текст модуля из phone/agent.mjs; подменяем только "sdk".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { INGEST_MODULE } = await import("../phone/agent.mjs");

const SHIM = `
const S = () => (globalThis.__SAWAP_INGEST_TEST__ ??= { tables: new Map(), api: [] });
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sawap-ingest-ls-"));
  const mod = INGEST_MODULE.replaceAll('from "sdk/db"', 'from "./sdk-db.mjs"').replaceAll('from "sdk"', 'from "./sdk.mjs"');
  fs.writeFileSync(path.join(dir, "sdk.mjs"), SHIM);
  fs.writeFileSync(path.join(dir, "sdk-db.mjs"), 'export { eq, table, text, integer, json } from "./sdk.mjs";\n');
  fs.writeFileSync(path.join(dir, "ingest.mjs"), mod);
  try {
    return await import(pathToFileURL(path.join(dir, "ingest.mjs")).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const T = "turn-ls-1";
function seed(llmCtx, status = "generating", extraTurns = []) {
  globalThis.__SAWAP_INGEST_TEST__ = {
    tables: new Map(),
    api: [],
  };
  const s = globalThis.__SAWAP_INGEST_TEST__;
  s.tables.set("turns", [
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
    ...extraTurns,
  ]);
  s.tables.set("settings", []);
  s.tables.set("conversations", []);
  s.tables.set("users", []);
}
const state = () => globalThis.__SAWAP_INGEST_TEST__;
const settingsMap = () => Object.fromEntries(state().tables.get("settings").map((r) => [r.key, r.value]));
const turnRow = () => state().tables.get("turns")[0];

test("checkpoint-финал обновляет RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({});
  const r = await m.default({ kind: "checkpoint", done: true, convId: 1, upto: 5, result: { content: "сводка" } });
  assert.equal(r.ok, true);
  const seen = Number(settingsMap().RELAY_LAST_SEEN);
  assert.ok(seen > 0, "RELAY_LAST_SEEN не записан");
});

test("summary-финал обновляет RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({});
  await m.default({ kind: "summary", done: true, convId: 1, result: { content: "резюме" } });
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});

test("portrait-финал обновляет RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({});
  await m.default({ kind: "portrait", done: true, tgId: 42, result: { content: "портрет" } });
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});

test("no_turn обновляет RELAY_LAST_SEEN (ход удалён — телефон всё равно жив)", async () => {
  const m = await loadModule();
  seed({});
  const r = await m.default({ turnId: "turn-none", nonce: "n1", content: "x" });
  assert.equal(r.skip, "no_turn");
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});

test("stopped-ход обновляет RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({ nonce: "n1", kind: "chat" }, "stopped");
  const r = await m.default({ turnId: T, nonce: "n1", content: "x" });
  assert.equal(r.skip, "stopped");
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});

test("ask-обновление пишет RELAY_LAST_SEEN до черновиков", async () => {
  const m = await loadModule();
  seed({ nonce: "n1", kind: "chat" });
  await m.default({ turnId: T, nonce: "n1", ask: { nonce: "n1:ask:1", state: "asked", questions: [{ question: "q", options: [{ label: "a" }, { label: "b" }] }] } });
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
  assert.equal(turnRow().llmCtx.askUser.state, "asked");
});

test("done-финал пишет RELAY_LAST_SEEN до записи результата", async () => {
  const m = await loadModule();
  seed({ nonce: "n1", kind: "chat" });
  await m.default({ turnId: T, nonce: "n1", kind: "chat", done: true, result: { content: "ок" }, error: null });
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
  assert.equal(turnRow().llmCtx.stage, "result_ready");
});

test("nonce/kind-скипы тоже обновляют RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({ nonce: "n2", kind: "chat", stage: "advancing" });
  const r = await m.default({ turnId: T, nonce: "n1", content: "x" });
  assert.equal(r.skip, "nonce");
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});

test("стрим-кусок обновляет RELAY_LAST_SEEN", async () => {
  const m = await loadModule();
  seed({ nonce: "n1", kind: "chat" });
  await m.default({ turnId: T, nonce: "n1", content: "кусок" });
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
  assert.equal(turnRow().answerText, "кусок");
});

test("RELAY_LAST_SEEN — upsert: одна строка, значение освежается", async () => {
  const m = await loadModule();
  seed({});
  await m.default({ turnId: "turn-none" });
  const first = settingsMap().RELAY_LAST_SEEN;
  await new Promise((r) => setTimeout(r, 5));
  await m.default({ turnId: "turn-none" });
  const rows = state().tables.get("settings").filter((r) => r.key === "RELAY_LAST_SEEN");
  assert.equal(rows.length, 1, "дубликаты RELAY_LAST_SEEN");
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) >= Number(first));
});

test("слитый heartbeat: tunnel=0 пишет PHONE_TUNNEL_OK=0", async () => {
  const m = await loadModule();
  seed({});
  await m.default({ turnId: "turn-none", tunnel: 0 });
  assert.equal(settingsMap().PHONE_TUNNEL_OK, "0");
});

test("слитый heartbeat: state пишется в PHONE_STATE/PHONE_STATE_AT", async () => {
  const m = await loadModule();
  seed({});
  const snap = { at: 123, agentVersion: "sawap-agent-v39" };
  await m.default({ turnId: "turn-none", tunnel: 1, state: snap });
  const saved = JSON.parse(settingsMap().PHONE_STATE);
  assert.equal(saved.agentVersion, "sawap-agent-v39");
  assert.equal(settingsMap().PHONE_TUNNEL_OK, "1");
  assert.ok(Number(settingsMap().PHONE_STATE_AT) > 0);
});

test("tunnel/state принимаются и на живом стриме (не только на скипе)", async () => {
  const m = await loadModule();
  seed({ nonce: "n1", kind: "chat" });
  await m.default({ turnId: T, nonce: "n1", content: "кусок", tunnel: 1, state: { at: 5, agentVersion: "v" } });
  assert.equal(turnRow().answerText, "кусок");
  assert.equal(settingsMap().PHONE_TUNNEL_OK, "1");
  assert.ok(Number(settingsMap().RELAY_LAST_SEEN) > 0);
});
