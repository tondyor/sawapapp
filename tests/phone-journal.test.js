import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventJournal } from '../phone/agent.mjs';

test('журнал восстанавливает события и дедупликацию после подтверждения и перезапуска', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sawap-journal-'));
  try {
    const base = {jobId:'j',tgId:1,conversationId:2,attemptId:'a'};
    const event = {...base,seq:1,eventId:'a:1',type:'progress',text:'one'};
    let j = new EventJournal(dir);
    assert.equal(j.append(event), true);
    assert.equal(j.append(event), false);
    assert.equal(j.batch(4096).length, 1);
    j.acknowledge({acknowledged:['a:1']});
    j = new EventJournal(dir);
    assert.equal(j.batch(4096).length, 0);
    assert.equal(j.append(event), false);
    assert.throws(() => j.append({...base,tgId:9,seq:2,eventId:'a:2',type:'final',text:'x'}), /identity/);
    assert.throws(() => j.append({...base,seq:3,eventId:'a:3',type:'final',text:'x'}), /sequence/);
    j.append({...base,seq:2,eventId:'a:2',type:'final',text:'done'});
    j = new EventJournal(dir);
    assert.equal(j.batch(4096)[0].text, 'done');
    assert.throws(() => j.append({...base,seq:3,eventId:'a:3',type:'progress',text:'x'}), /sequence/);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'events.json'))).events.length, 1);
    if (process.platform !== 'win32') assert.equal(statSync(path.join(dir, 'events.json')).mode & 0o077, 0);
    j.acknowledge({discarded:['a:2']});
    assert.equal(new EventJournal(dir).batch(4096).length, 0);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

test('очистка подтверждённых терминальных попыток требует серверной гарантии и выдержки', () => {
  const dir=mkdtempSync(path.join(tmpdir(),'sawap-prune-'));
  try {
    const j=new EventJournal(dir); const e={jobId:'j',tgId:1,conversationId:2,attemptId:'a',seq:1,eventId:'a:1',type:'final',text:'done'};
    j.append(e); j.acknowledge({acknowledged:['a:1']}, 1000);
    assert.throws(()=>j.pruneAcknowledged({now:200000}),/guarantee/);
    j.pruneAcknowledged({now:120000,serverGuaranteesNoReuse:true}); assert.ok(j.attempts.a);
    j.pruneAcknowledged({now:122000,serverGuaranteesNoReuse:true}); assert.equal(j.attempts.a,undefined);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
