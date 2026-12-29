import test from 'node:test';
import assert from 'node:assert/strict';
import {phoneSqlite} from './helpers/phone-sqlite.mjs';
const turn={turnId:'t',tgId:42,convId:1,nonce:'n',kind:'chat'};
const cases=[
 ['checkpoint',{kind:'checkpoint',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'a',upto:5,result:{content:'сводка'}}],
 ['summary',{kind:'summary',done:true,convId:1,tgId:42,historyVersion:1,attemptNonce:'a',result:{content:'резюме'}}],
 ['portrait',{kind:'portrait',done:true,tgId:42,result:{content:'портрет'}}],
 ['no_turn',{turnId:'missing'}],
 ['stopped',{...turn,content:'x'},'stopped'],
 ['ask',{...turn,ask:{nonce:'n:ask:1',state:'asked',questions:[]}}],
 ['done',{...turn,done:true,result:{content:'ок'}}],
 ['nonce',{...turn,nonce:'old',content:'x'}],
 ['stream',{...turn,content:'кусок'}],
 ['tunnel',{turnId:'missing',tunnel:0}],
 ['state',{turnId:'missing',tunnel:1,state:{at:123,agentVersion:'v'}}],
 ['stream state',{...turn,content:'кусок',tunnel:1,state:{at:5}}],
];
for(const [name,input,status] of cases)test(`RELAY_LAST_SEEN сохраняется: ${name}`,async()=>{const b=await phoneSqlite();try{
 b.seedTurn({nonce:'n',kind:'chat'},status||'generating');await b.ingest(input);
 const settings=Object.fromEntries(b.db.prepare('SELECT key,value FROM settings').all().map(r=>[r.key,r.value]));assert.ok(Number(settings.RELAY_LAST_SEEN)>0);
 if(name==='tunnel')assert.equal(settings.PHONE_TUNNEL_OK,'0');
 if(name==='state') {assert.equal(JSON.parse(settings.PHONE_STATE).agentVersion,'v');assert.ok(Number(settings.PHONE_STATE_AT)>0)}
 if(name==='stream'||name==='stream state')assert.equal(b.turn().answer_text,'кусок');
 if(name==='done')assert.equal(b.turn().llmCtx.stage,'result_ready');
 if(name==='ask')assert.equal(b.turn().llmCtx.askUser.state,'asked');
 }finally{b.close()}});
test('RELAY_LAST_SEEN обновляется без дубликатов',async()=>{const b=await phoneSqlite();try{await b.ingest({turnId:'missing'});await b.ingest({turnId:'missing'});assert.equal(b.db.prepare("SELECT count(*) AS n FROM settings WHERE key='RELAY_LAST_SEEN'").get().n,1)}finally{b.close()}});
