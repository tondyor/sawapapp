import * as base from "./sdk-db-shim.mjs";
export { integer, text, boolean, json, index, uniqueIndex, check, eq, ne, gt, gte, lt, lte, inArray, notInArray, isNull, isNotNull, and, or, not, desc, asc, sql } from "./sdk-db-shim.mjs";
export function table(name, columns, indexes) {
  const t=base.table(name,columns,indexes); for (const c of Object.values(t.__cols)) c.__table=name; return t;
}
const jsonColumns = new Set(['input_snapshot','request_snapshot','question','result','llm_ctx','meta','tools','plan','findings','compaction']);
const q = n => `"${String(n).replaceAll('"','""')}"`;
const col = c => `${q(c.__table)}.${q(c.name)}`;
const val = v => v instanceof Date ? v.getTime() : (v && typeof v==='object' ? JSON.stringify(v) : v);
const dbi = () => globalThis.__DISPATCH_SQLITE__;
function tagged(expr, params) {
  let text=expr.strings[0];
  expr.values.forEach((x,i)=>{ if(x && x.__table && x.name) text+=col(x); else {text+='?';params.push(val(x));} text+=expr.strings[i+1]; });
  return text;
}
function condition(c, params) {
  if(c.__sql) return tagged(c,params);
  if(c.op==='and'||c.op==='or') return `(${c.conds.map(x=>condition(x,params)).join(c.op==='and'?' AND ':' OR ')})`;
  if(c.op==='not') return `NOT (${condition(c.cond,params)})`;
  if(c.op==='isNull'||c.op==='isNotNull') return `${col(c.col)} IS ${c.op==='isNotNull'?'NOT ':''}NULL`;
  if(c.op==='inArray'||c.op==='notInArray') {const a=c.val.map(val);params.push(...a);return `${col(c.col)} ${c.op==='notInArray'?'NOT ':''}IN (${a.map(()=>'?').join(',')})`;}
  const op={eq:'=',ne:'!=',gt:'>',gte:'>=',lt:'<',lte:'<='}[c.op]; if(!op) throw Error(`bad condition ${c.op}`);
  params.push(val(c.val));return `${col(c.col)} ${op} ?`;
}
function decode(row, mapping) {
  if(!row) return null; const result={};
  for (const [key,c] of Object.entries(mapping)) {let v=row[key]; if(jsonColumns.has(c.name)&&typeof v==='string') {try {v=JSON.parse(v);}catch{}} result[key]=v;}
  return result;
}
export const db={
  select(projection) {
    let table, where=[], orders=[], limit;
    const b={from(t){table=t;return b;},where(...c){where.push(...c);return b;},orderBy(...o){orders.push(...o);return b;},limit(n){limit=n;return b;},
      async all(){const mapping=projection??table.__cols;const p=[];let query=`SELECT ${Object.entries(mapping).map(([k,c])=>`${col(c)} AS ${q(k)}`).join(',')} FROM ${q(table.__table)}`;
        if(where.length)query+=' WHERE '+where.map(c=>condition(c,p)).join(' AND ');
        if(orders.length)query+=' ORDER BY '+orders.map(x=>col(x.col??x)+(x.__order==='desc'?' DESC':'')).join(',');
        if(limit!=null)query+=` LIMIT ${Number(limit)}`;
        return dbi().prepare(query).all(...p).map(r=>decode(r,mapping));}, async get(){return (await b.all())[0]??null;}}; return b;
  },
  update(t) {let patch,where=[];const b={set(x){patch=x;return b;},where(...x){where.push(...x);return b;},async run(){const p=[];let query=`UPDATE ${q(t.__table)} SET `+Object.entries(patch).map(([k,v])=>{p.push(val(v));return `${q(t[k].name)}=?`;}).join(',');
      if(where.length)query+=' WHERE '+where.map(x=>condition(x,p)).join(' AND ');return {rowsAffected:Number(dbi().prepare(query).run(...p).changes)};},then(resolve,reject){return b.run().then(resolve,reject);}};return b;},
  delete(t) {let where=[];const b={where(...x){where.push(...x);return b;},async run(){const p=[];let query=`DELETE FROM ${q(t.__table)}`;if(where.length)query+=' WHERE '+where.map(x=>condition(x,p)).join(' AND ');return {rowsAffected:Number(dbi().prepare(query).run(...p).changes)};},then(resolve,reject){return b.run().then(resolve,reject);}};return b;},
  insert(t) {let values, conflict='', returning; const b={values(v){values=v;return b;}, onConflictDoNothing(){conflict=' ON CONFLICT DO NOTHING';return b;}, onConflictDoUpdate({target,set}){conflict=` ON CONFLICT(${q(target.name)}) DO UPDATE SET `+Object.entries(set).map(([k,v])=>`${q(t[k].name)}=${typeof v === 'number' ? v : "'"+String(v).replaceAll("'","''")+"'"}`).join(',');return b;}, returning(p){returning=p??t.__cols;return b;}, async run(){const rows=Array.isArray(values)?values:[values], out=[];let changes=0,lastInsertRowid=0;for(const row of rows){const entries=Object.entries(row).filter(([,v])=>v!==undefined), p=entries.map(([,v])=>val(v));let query=`INSERT INTO ${q(t.__table)} (${entries.map(([k])=>q(t[k].name)).join(',')}) VALUES (${entries.map(()=>'?').join(',')})${conflict}`;if(returning)query+=' RETURNING '+Object.entries(returning).map(([k,c])=>`${q(c.name)} AS ${q(k)}`).join(',');if(returning)out.push(...dbi().prepare(query).all(...p).map(r=>decode(r,returning)));else {const result=dbi().prepare(query).run(...p);changes+=Number(result.changes);lastInsertRowid=Number(result.lastInsertRowid);}}return returning?out:{rowsAffected:changes,lastInsertRowid};}};return b;},
  async get(expr,params={}){if(typeof expr==='string')return dbi().prepare(expr).get(params)??null;const p=[];return dbi().prepare(tagged(expr,p)).get(...p)??null;},
  async all(expr){const p=[];return dbi().prepare(tagged(expr,p)).all(...p);},
  async run(expr,params={}){ if(typeof expr==='string') {const result={rowsAffected:Number(dbi().prepare(expr).run(params).changes)}; if(globalThis.__DISPATCH_AFTER_SQL__) await globalThis.__DISPATCH_AFTER_SQL__(expr,params); return result;}const p=[];return {rowsAffected:Number(dbi().prepare(tagged(expr,p)).run(...p).changes)};}
};
