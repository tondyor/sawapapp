import test from 'node:test';
import assert from 'node:assert/strict';
import {phoneSqlite} from './helpers/phone-sqlite.mjs';
const base={turnId:'t',tgId:42,convId:1,nonce:'n',kind:'chat'};
for (const [name,seed,input,valid] of [
 ['чужой nonce не меняет ход',{nonce:'new',kind:'chat'},{...base,done:true},false],
 ['завершённый ход не меняется',{nonce:'n',kind:'chat',stage:'advancing'},{...base,done:true},false],
 ['совпавший nonce записывает финал',{nonce:'n',kind:'chat'},{...base,done:true,result:{content:'ок'}},true],
 ['чужой владелец не меняет ход',{nonce:'n',kind:'chat'},{...base,tgId:43,done:true},false],
 ['чужой диалог не меняет ход',{nonce:'n',kind:'chat'},{...base,convId:2,done:true},false],
 ['чужой тип не меняет ход',{nonce:'n',kind:'chat'},{...base,kind:'summary',done:true},false],
]) test(name,async()=>{const b=await phoneSqlite();try{b.seedTurn(seed,name.startsWith('завершённый')?'error':'generating');const before=JSON.stringify(b.turn());const r=await b.ingest(input);if(valid){assert.equal(r.ok,true);assert.equal(b.turn().llmCtx.stage,'result_ready')}else assert.equal(JSON.stringify(b.turn()),before)}finally{b.close()}});
