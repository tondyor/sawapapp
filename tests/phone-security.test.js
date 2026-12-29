import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { createRequestAuthorizer, collectPhoneState, readBody, confirmTunnelCandidate, createManageRunScheduler, filterAllowedTools } from '../phone/agent.mjs';

const secret = 'a'.repeat(64);
const ts = 1800000000000;
const key = Buffer.from(secret, 'hex');
function request({ id = '1'.repeat(32), path = '/task', body = '{"type":"ask_answer"}' } = {}) {
  const iv = Buffer.alloc(12, 2);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`v1\nrequest\nPOST\n${path}\n${id}\n${ts}`));
  const data = Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()]);
  return Buffer.from(JSON.stringify({v:1,id,ts,iv:iv.toString('hex'),data:data.toString('hex')}));
}
test('аутентификация, ответ и защита от повтора', () => {
  const auth = createRequestAuthorizer({now: () => ts});
  const raw = request();
  const result = auth({relaySecret:secret}, 'POST', '/task', raw);
  assert.equal(result.body.toString(), '{"type":"ask_answer"}');
  const response = JSON.parse(result.encryptResponse(200, Buffer.from('ok')));
  const encrypted = Buffer.from(response.data, 'hex');
  const dec = createDecipheriv('aes-256-gcm', key, Buffer.from(response.iv, 'hex'));
  dec.setAAD(Buffer.from(`v1\nresponse\nPOST\n/task\n${response.id}\n${ts}\n200`));
  dec.setAuthTag(encrypted.subarray(-16));
  assert.equal(Buffer.concat([dec.update(encrypted.subarray(0,-16)), dec.final()]).toString(), 'ok');
  assert.equal(auth({relaySecret:secret}, 'POST', '/task', raw), null);
});
test('подмена маршрута, данных, времени и секрета отклоняется', () => {
  const raw = request();
  const auth = createRequestAuthorizer({now: () => ts});
  assert.equal(auth({relaySecret:secret}, 'POST', '/cancel', raw), null);
  assert.equal(auth({relaySecret:secret}, 'POST', '/task?x=1', raw), null);
  assert.equal(auth({relaySecret:'b'.repeat(64)}, 'POST', '/task', raw), null);
  assert.equal(createRequestAuthorizer({now: () => ts + 60001})({relaySecret:secret}, 'POST', '/task', raw), null);
  const bad = JSON.parse(raw); bad.data = '00'.repeat(bad.data.length / 2);
  assert.equal(auth({relaySecret:secret}, 'POST', '/task', Buffer.from(JSON.stringify(bad))), null);
  assert.ok(auth({relaySecret:secret}, 'POST', '/task', raw));
});
test('диагностика не содержит оболочку, журналы и вывод туннеля', () => {
  const state = collectPhoneState();
  for (const name of ['files','logTail','supervisorLogTail','crash','lastCloudflaredOutput','lastLocaltunnelOutput']) assert.equal(name in state, false);
});

test('общий бюджет входящих тел освобождается после обрыва', async () => {
  const chunk = Buffer.alloc(1024 * 1024);
  const first = new PassThrough();
  const firstResult = readBody(first).catch(e => e);
  for (let i = 0; i < 24; i++) first.write(chunk);
  const second = new PassThrough();
  const secondResult = readBody(second).catch(e => e);
  for (let i = 0; i < 24; i++) second.write(chunk);
  const overflow = new PassThrough();
  const overflowResult = readBody(overflow).catch(e => e);
  for (let i = 0; i < 17; i++) overflow.write(chunk);
  assert.match((await overflowResult).message, /payload too large/);
  second.destroy();
  await secondResult;
  first.destroy();
  assert.match((await firstResult).message, /request closed/);
  const third = new PassThrough();
  const thirdResult = readBody(third);
  third.end(Buffer.from('ok'));
  assert.equal((await thirdResult).toString(), 'ok');
});

test('туннель переключается только после подтверждённой регистрации', async () => {
  let calls = 0; let active = 'old';
  const ok = await confirmTunnelCandidate({ url:'new', alive:() => true,
    registerFn:async () => { calls++; assert.equal(active, 'old'); return calls === 2; },
    retry:async () => {}, activate:() => { active = 'new'; } });
  assert.equal(ok, true); assert.equal(calls, 2); assert.equal(active, 'new');
});

test('единая очередь manage/run отдаёт приоритет финалу', async () => {
  let release; const gate = new Promise(r => { release = r; }); const seen = [];
  const run = createManageRunScheduler(async (_name, _source, args) => {
    seen.push(args.name); if (args.name === 'first') await gate;
  });
  const first = run('x', 'x', {name:'first'});
  const progress = run('x', 'x', {name:'progress'});
  const final = run('x', 'x', {name:'final',done:true});
  release(); await Promise.all([first, progress, final]);
  assert.deepEqual(seen, ['first','final','progress']);
});

test('инструменты ограничены списком задания и доступны только чату', () => {
  const tools=[{function:{name:'calculator'}},{function:{name:'web_search'}}];
  assert.deepEqual(filterAllowedTools({kind:'chat',tools:['calculator','unknown']},tools),[tools[0]]);
  assert.deepEqual(filterAllowedTools({kind:'summary',tools:['web_search']},tools),[]);
  assert.deepEqual(filterAllowedTools({kind:'chat',tools:[]},tools),[]);
});
