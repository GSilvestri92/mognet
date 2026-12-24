import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-kb-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
const { agyGrant, claudeKb, codexKb, kb, kbTools } = await import('../kb.mjs');
const { readJson, writeJson } = await import('../config.mjs');

const config = join(home, '.gemini', 'config', 'mcp_config.json');
mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
mkdirSync(join(home, '.mognet'));
const permissions = (args) => JSON.parse(args.at(-1)).permissions;

const settings = join(home, '.mognet', 'config.json');
const connect = () => writeFileSync(config, JSON.stringify({ mcpServers: { cartographer: { url: 'http://kb' } } }));
const nothing = () => {
  assert.deepEqual(kbTools(), []);
  assert.deepEqual(claudeKb(), []);
  assert.equal(codexKb(), '');
  assert.deepEqual(permissions(agyGrant()).allow, []);
};
const said = (t, mode) => {
  const log = t.mock.method(console, 'log', () => {});
  try { kb(mode); return log.mock.calls[0].arguments[0]; } finally { log.mock.restore(); }
};
beforeEach(() => { for (const file of [config, settings]) rmSync(file, { force: true }); });

test('a connected Cartographer grants nothing until it is turned on', (t) => {
  connect();
  nothing();
  assert.equal(said(t), 'Cartographer KB: off');
});

test('turned on but not connected, nothing is granted', (t) => {
  writeJson(settings, { kb: 'write' });
  for (const content of [null, '{', 'null', '{}', '{"mcpServers":{}}']) {
    if (content) writeFileSync(config, content);
    nothing();
  }
  assert.match(said(t), /write \(not connected/);
});

test('kb refuses unknown modes, and read or write without a connection, saving nothing', () => {
  for (const mode of ['on', '', 'constructor']) assert.throws(() => kb(mode), /usage/);
  for (const mode of ['read', 'write']) assert.throws(() => kb(mode), /cartographer connect/);
  assert.equal(readJson(settings, null), null);
});

test('a damaged or unknown saved setting counts as off', () => {
  connect();
  for (const content of ['{', 'null', '{"kb":"constructor"}', '{"kb":true}']) {
    writeFileSync(settings, content);
    nothing();
  }
});

test('agyGrant denies every write without a folder, and allows only the folder with one', () => {
  assert.deepEqual(permissions(agyGrant()).deny, ['write_file(*)', 'command(*)']);
  assert.ok(!agyGrant().includes('--sandbox'));
  const granted = agyGrant('/repo');
  assert.ok(granted.includes('--sandbox'));
  assert.deepEqual(permissions(granted).deny, ['command(*)']);
  assert.ok(permissions(granted).allow.includes('write_file(/repo)'));
  const working = agyGrant('/repo', true);
  assert.ok(working.includes('--sandbox') && permissions(working).allow.includes('command(*)'));
  assert.deepEqual(permissions(working).deny, []);
  assert.deepEqual(permissions(agyGrant(null, true)).deny, ['write_file(*)', 'command(*)']);
});

test('read grants no writing tool, write adds them, and neither can delete, move or touch secrets', (t) => {
  connect();
  said(t, 'read');
  assert.ok(kbTools().includes('search'));
  for (const tool of kbTools()) assert.doesNotMatch(tool, /write|patch|new|append/);
  assert.ok(claudeKb().at(-1).split(',').includes('mcp__cartographer__search'));
  assert.match(claudeKb()[1], /http:\/\/kb/);
  assert.match(codexKb(), /tools\.search\.approval_mode=approve/);
  assert.ok(permissions(agyGrant()).allow.includes('mcp(cartographer/search)'));
  said(t, 'write');
  assert.ok(kbTools().includes('concept_write'));
  for (const tool of kbTools()) assert.doesNotMatch(tool, /delete|move|batch|secret|artifact_write/);
  assert.equal(said(t, 'off'), 'Cartographer KB: off');
  nothing();
});

test('writeJson leaves only the finished file, and readJson treats a damaged one as absent', () => {
  const file = join(home, 'new', 'a.json');
  writeJson(file, { a: 1 });
  assert.deepEqual(readdirSync(join(home, 'new')), ['a.json']);
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}\n');
  writeFileSync(file, '{"a');
  assert.equal(readJson(file, 'none'), 'none');
});

test('writeJson removes the partial file when the final one cannot be replaced', () => {
  const folder = join(home, 'blocked');
  mkdirSync(join(folder, 'a.json', 'inside'), { recursive: true });
  assert.throws(() => writeJson(join(folder, 'a.json'), { secret: 1 }));
  assert.deepEqual(readdirSync(folder), ['a.json']);
});
