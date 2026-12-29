import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootstrapRelaySecret } from '../phone/agent.mjs';

const secret = 'a'.repeat(64);
const source = `export const BOT_TOKEN = "synthetic";\nexport const RELAY_SECRET = "${secret}";\n`;
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'sawap-bootstrap-'));
  const file = path.join(dir, 'config.json');
  const cfg = { manageToken: 'app123:synthetic', nvidiaKey: 'synthetic', extra: 42 };
  writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
  return { dir, file, cfg, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function reply(src = source) {
  return { ok: true, json: async () => ({ ok: true, result: { canonical_modules: { 'lib/secrets': src } } }) };
}
test('получение только через штатный HTTPS и атомарное сохранение', async () => {
  const f = fixture();
  try {
    assert.equal(await bootstrapRelaySecret(f.cfg, f.file, async (url, options) => {
      assert.equal(url, 'https://cloud.telegram.org/app123/manage/get');
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, 'GET');
      return reply();
    }), true);
    assert.equal(f.cfg.relaySecret, secret);
    assert.deepEqual(JSON.parse(readFileSync(f.file, 'utf8')), { manageToken: 'app123:synthetic', nvidiaKey: 'synthetic', extra: 42, relaySecret: secret });
    if (process.platform !== 'win32') assert.equal(statSync(f.file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(f.dir), ['config.json']);
  } finally { f.cleanup(); }
});
test('ошибки и некорректный модуль допускают повтор без записи', async () => {
  const f = fixture();
  try {
    for (const request of [async () => ({ ok: false, status: 429 }), async () => { throw Error('synthetic'); }, async () => reply('export const RELAY_SECRET = "bad";'), async () => reply(source + source)]) {
      assert.equal(await bootstrapRelaySecret(f.cfg, f.file, request), false);
      assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).relaySecret, undefined);
      assert.deepEqual(readdirSync(f.dir), ['config.json']);
    }
    assert.equal(await bootstrapRelaySecret(f.cfg, f.file, async () => reply()), true);
  } finally { f.cleanup(); }
});
test('проверка идентификатора и сохранение уже установленного секрета', async () => {
  const f = fixture();
  try {
    f.cfg.manageToken = '../wrong:synthetic';
    assert.equal(await bootstrapRelaySecret(f.cfg, f.file, () => { throw Error('unexpected'); }), false);
    f.cfg.manageToken = 'app123:synthetic';
    const existing = 'b'.repeat(64);
    writeFileSync(f.file, JSON.stringify({ ...f.cfg, relaySecret: existing }));
    assert.equal(await bootstrapRelaySecret(f.cfg, f.file, async () => reply()), true);
    assert.equal(f.cfg.relaySecret, existing);
    assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).relaySecret, existing);
  } finally { f.cleanup(); }
});
