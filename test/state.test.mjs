import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-state-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
globalThis.fetch = async () => { throw new Error('no network in tests'); };

const { load, save, forget } = await import('../state.mjs');
const file = join(home, '.mognet', 'session.json');
const one = join(home, 'One');
const two = join(home, 'Two');
const entry = { current: 'codex', auto: true, sessions: { codex: { id: 'a', write: true } } };

test('missing and old state grant neither a conversation nor auto mode', () => {
  assert.deepEqual(load(one), { sessions: {} });
  save(one, entry);
  writeFileSync(file, JSON.stringify(entry));
  assert.deepEqual(load(one), { sessions: {} });
});

test('save resolves folder keys and preserves intervening changes in other folders', () => {
  save(one, entry);
  const updated = load(join(one, 'sub', '..'));
  assert.deepEqual(updated, entry);
  if (process.platform === 'win32') assert.deepEqual(load(one.toUpperCase()), entry);
  save(two, { auto: true, sessions: {} });
  updated.auto = false;
  save(one, updated);
  assert.equal(load(two).auto, true);
  save(two, { auto: false, sessions: {} });
  const key = process.platform === 'win32' ? one.toLowerCase() : one;
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { folders: { [key]: updated } });
});

test('load and save preserve malformed state until it is moved aside', () => {
  for (const bad of ['{', 'null', '{"folders":[]}', '{"folders":{"bad":{"sessions":null}}}']) {
    writeFileSync(file, bad);
    assert.throws(() => load(one), /session\.json.*node mognet\.mjs new/);
    assert.throws(() => save(two, entry), /session\.json/);
    assert.equal(readFileSync(file, 'utf8'), bad);
    forget(one);
    assert.equal(readFileSync(file + '.bad', 'utf8'), bad);
    assert.deepEqual(load(one), { sessions: {} });
  }
});
