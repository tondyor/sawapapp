// Тестовый шим "sdk/db": in-memory таблицы + операторы, достаточные для
// загрузки РЕАЛЬНЫХ серверных модулей tgcloud (turn/chain/chat/relay/...).
// Строки лежат под JS-именами колонок (camelCase) — как их читает код.
// Каждая выборка возвращает КОПИИ строк: параллельные читатели обязаны
// видеть свои снимки (как в реальной БД), иначе гонки не воспроизводятся.
// Условный UPDATE возвращает { rowsAffected } — на нём держатся CAS-тесты.

function S() {
  return (globalThis.__SAWAP_SERVER_TEST__ ??= {
    tables: new Map(),
    api: [],
    fetchCalls: [],
    cache: new Map(),
  });
}

function rowsOf(name) {
  const s = S();
  if (!s.tables.has(name)) s.tables.set(name, []);
  return s.tables.get(name);
}

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const colProp = (ref) => ref?.__prop ?? String(ref?.name ?? "");
const rowVal = (row, ref) => row[colProp(ref)];

function valOf(v) {
  return v instanceof Date ? v.getTime() : v;
}
function eqVals(a, b) {
  const na = valOf(a);
  const nb = valOf(b);
  if (na === nb) return true;
  if (na == null || nb == null) return false;
  return String(na) === String(nb);
}
function cmpVals(a, b) {
  const na = valOf(a);
  const nb = valOf(b);
  if (typeof na === "number" && typeof nb === "number") return na - nb;
  return String(na ?? "").localeCompare(String(nb ?? ""));
}

// sql`json_extract(${turns.llmCtx}, '$.stage') = ${stage}` — единственный
// SQL-предикат, который реально использует прод-код (CAS по стадии).
// Всё остальное — громкая ошибка: шим не должен молча «угадывать».
function evalSql(cond, row) {
  const q = cond.strings.join("?");
  if (/^EXISTS \(SELECT 1 FROM conversations c WHERE c\.id\s*=\s*\? AND c\.tg_id\s*=\s*\? AND c\.deleting_at IS NULL\)$/.test(q)) {
    return rowsOf("conversations").some(c => eqVals(c.id, rowVal(row, cond.values[0])) &&
      eqVals(c.tgId, rowVal(row, cond.values[1])) && c.deletingAt == null);
  }
  const m = q.match(/json_extract\(\?,\s*'\$\.([A-Za-z0-9_]+)'\)\s*=\s*\?/);
  if (m) {
    let v = rowVal(row, cond.values[0]);
    if (typeof v === "string") {
      try { v = JSON.parse(v); } catch { v = null; }
    }
    return String(v?.[m[1]] ?? "") === String(cond.values[1] ?? "");
  }
  throw new Error(`sdk shim: неподдержанный sql-предикат: ${q}`);
}

function evalCond(cond, row) {
  if (cond == null) return true;
  if (Array.isArray(cond)) return cond.every((c) => evalCond(c, row));
  if (cond.__sql) return evalSql(cond, row);
  switch (cond.op) {
    case "eq": return eqVals(rowVal(row, cond.col), cond.val);
    case "ne": return !eqVals(rowVal(row, cond.col), cond.val);
    case "gt": return cmpVals(rowVal(row, cond.col), cond.val) > 0;
    case "gte": return cmpVals(rowVal(row, cond.col), cond.val) >= 0;
    case "lt": return cmpVals(rowVal(row, cond.col), cond.val) < 0;
    case "lte": return cmpVals(rowVal(row, cond.col), cond.val) <= 0;
    case "inArray":
      return Array.isArray(cond.val) && cond.val.some((v) => eqVals(rowVal(row, cond.col), v));
    case "notInArray":
      return !(Array.isArray(cond.val) && cond.val.some((v) => eqVals(rowVal(row, cond.col), v)));
    case "isNull": return rowVal(row, cond.col) == null;
    case "isNotNull": return rowVal(row, cond.col) != null;
    case "and": return cond.conds.every((c) => evalCond(c, row));
    case "or": return cond.conds.some((c) => evalCond(c, row));
    case "not": return !evalCond(cond.cond, row);
    default:
      throw new Error(`sdk shim: неподдержанный оператор ${cond.op}`);
  }
}

function projectRow(row, proj) {
  if (!proj) return clone(row);
  const out = {};
  for (const [k, ref] of Object.entries(proj)) {
    out[k] = ref && typeof ref === "object" && "__prop" in ref
      ? clone(row[ref.__prop])
      : clone(ref);
  }
  return out;
}

function sortRows(rows, orders) {
  if (!orders?.length) return rows;
  return [...rows].sort((a, b) => {
    for (const o of orders) {
      const dir = o.__order === "desc" ? -1 : 1;
      const d = cmpVals(rowVal(a, o.col), rowVal(b, o.col));
      if (d !== 0) return d * dir;
    }
    return 0;
  });
}

// --- схема (table/text/integer/...) и операторы ---

export function table(name, cols /*, indexes */) {
  const t = { __table: name, __cols: {} };
  for (const [key, def] of Object.entries(cols || {})) {
    const c = def && typeof def === "object" ? def : { name: key };
    c.__prop = key;
    if (!c.name) c.name = key;
    t.__cols[key] = c;
    t[key] = c;
  }
  return t;
}

export function col(name) {
  const c = { name };
  c.primaryKey = (opts) => { c.__pk = true; c.__auto = Boolean(opts?.autoIncrement); return c; };
  c.unique = () => c;
  c.notNull = () => c;
  c.default = (v) => { c.defaultValue = v; return c; };
  c.deprecated = () => c;
  c.mode = () => c;
  return c;
}
export const text = col;
export const integer = col;
export const boolean = col;
export const json = col;
export const index = () => ({ on: () => ({}) });
export const uniqueIndex = () => ({ on: () => ({}) });
export const check = () => ({});

function rejectLeaseDate(c, v) {
  if (colProp(c) === "leaseUntil" && v instanceof Date)
    throw new TypeError("leaseUntil сравнивается числом миллисекунд, не Date");
}
export const eq = (c, v) => { rejectLeaseDate(c, v); return { op: "eq", col: c, val: v }; };
export const ne = (c, v) => ({ op: "ne", col: c, val: v });
export const gt = (c, v) => ({ op: "gt", col: c, val: v });
export const gte = (c, v) => ({ op: "gte", col: c, val: v });
export const lt = (c, v) => ({ op: "lt", col: c, val: v });
export const lte = (c, v) => { rejectLeaseDate(c, v); return { op: "lte", col: c, val: v }; };
export const inArray = (c, v) => ({ op: "inArray", col: c, val: v });
export const notInArray = (c, v) => ({ op: "notInArray", col: c, val: v });
export const isNull = (c) => ({ op: "isNull", col: c });
export const isNotNull = (c) => ({ op: "isNotNull", col: c });
export const and = (...cs) => ({ op: "and", conds: cs.flat() });
export const or = (...cs) => ({ op: "or", conds: cs.flat() });
export const not = (c) => ({ op: "not", cond: c });
export const desc = (c) => ({ __order: "desc", col: c });
export const asc = (c) => ({ __order: "asc", col: c });
export function sql(strings, ...values) {
  return { __sql: true, strings, values };
}
sql.raw = (s) => ({ __sql: true, strings: [String(s)], values: [] });

// --- сборщики запросов ---

export const db = {
  select(proj) {
    const q = { table: null, wheres: [], orders: [], lim: null, off: 0 };
    const run = async () => {
      await Promise.resolve(); // микротаска: параллельные запросы реально чередуются
      let rows = rowsOf(q.table.__table).filter((r) => q.wheres.every((c) => evalCond(c, r)));
      rows = sortRows(rows, q.orders);
      if (q.off) rows = rows.slice(q.off);
      if (q.lim != null) rows = rows.slice(0, q.lim);
      return rows.map((r) => projectRow(r, proj));
    };
    const b = {
      from(t) { q.table = t; return b; },
      where(...cs) { q.wheres.push(...cs); return b; },
      orderBy(...os) { q.orders.push(...os); return b; },
      limit(n) { q.lim = n; return b; },
      offset(n) { q.off = n; return b; },
      async all() { return run(); },
      async values() { return (await run()).map((r) => Object.values(r)); },
      async get() { return (await run())[0] ?? null; },
      then(res, rej) { return run().then(res, rej); },
    };
    return b;
  },

  update(t) {
    const q = { patch: null, wheres: [] };
    const run = async () => {
      await Promise.resolve();
      if (!q.patch) throw new Error("sdk shim: update без set()");
      let count = 0;
      for (const row of rowsOf(t.__table)) {
        if (q.wheres.every((c) => evalCond(c, row))) {
          Object.assign(row, clone(q.patch));
          count += 1;
        }
      }
      return { rowsAffected: count, lastInsertRowid: 0, rows: [] };
    };
    const b = {
      set(p) { q.patch = p; return b; },
      where(...cs) { q.wheres.push(...cs); return b; },
      async run() { return run(); },
      then(res, rej) { return run().then(res, rej); },
    };
    return b;
  },

  delete(t) {
    const q = { wheres: [] };
    const run = async () => {
      await Promise.resolve();
      const rows = rowsOf(t.__table);
      const keep = rows.filter((r) => !q.wheres.every((c) => evalCond(c, r)));
      const count = rows.length - keep.length;
      rows.length = 0;
      rows.push(...keep);
      return { rowsAffected: count, lastInsertRowid: 0, rows: [] };
    };
    const b = {
      where(...cs) { q.wheres.push(...cs); return b; },
      async run() { return run(); },
      then(res, rej) { return run().then(res, rej); },
    };
    return b;
  },

  insert(t) {
    let vals = null;
    let conflict = null;
    let returningProj;
    const apply = async () => {
      await Promise.resolve();
      const rows = rowsOf(t.__table);
      const list = Array.isArray(vals) ? vals : [vals];
      const out = [];
      for (const v of list) {
        const row = {};
        for (const [k, c] of Object.entries(t.__cols)) {
          if (v[k] !== undefined) row[k] = clone(v[k]);
          else if (c.defaultValue !== undefined && !c.defaultValue?.__sql) row[k] = clone(c.defaultValue);
        }
        for (const [k, v2] of Object.entries(v)) if (!(k in row)) row[k] = clone(v2);
        for (const [k, c] of Object.entries(t.__cols)) {
          if (c.__auto && row[k] === undefined) {
            row[k] = rows.reduce((m, r) => Math.max(m, Number(r[k]) || 0), 0) + 1;
          }
        }
        if (conflict?.type === "update") {
          const existing = rows.find((r) => eqVals(r[conflict.targetProp], row[conflict.targetProp]));
          if (existing) {
            Object.assign(existing, clone(conflict.set));
            out.push(clone(existing));
            continue;
          }
        } else if (conflict?.type === "nothing") {
          if (rows.some((r) => eqVals(r[conflict.targetProp], row[conflict.targetProp]))) continue;
        }
        rows.push(row);
        out.push(clone(row));
      }
      return out;
    };
    const b = {
      values(v) { vals = v; return b; },
      onConflictDoUpdate({ target, set }) { conflict = { type: "update", targetProp: colProp(target), set }; return b; },
      onConflictDoNothing({ target } = {}) { conflict = { type: "nothing", targetProp: colProp(target) }; return b; },
      returning(proj) { returningProj = proj ?? null; return b; },
      async run() {
        const out = await apply();
        if (returningProj !== undefined) return out.map((r) => projectRow(r, returningProj));
        return { rowsAffected: out.length, lastInsertRowid: out.at(-1)?.id ?? 0, rows: [] };
      },
      then(res, rej) {
        return apply()
          .then((out) => (returningProj !== undefined ? out.map((r) => projectRow(r, returningProj)) : { rowsAffected: out.length, lastInsertRowid: out.at(-1)?.id ?? 0, rows: [] }))
          .then(res, rej);
      },
    };
    return b;
  },

  async $count(t) { return rowsOf(t.__table).length; },
};
