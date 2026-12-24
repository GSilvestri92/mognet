import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-kb-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
const { TOOLS, agyGrant, claudeKb, codexKb } = await import('../kb.mjs');
const { readJson, writeJson } = await import('../config.mjs');

const config = join(home, '.gemini', 'config', 'mcp_config.json');
mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
const permissions = (args) => JSON.parse(args.at(-1)).permissions;

test('without a readable Cartographer entry nothing is granted', () => {
  for (const content of [null, '{', 'null', '{}', '{"mcpServers":{}}']) {
    if (content) writeFileSync(config, content);
    assert.deepEqual(claudeKb(), [], content);
    assert.equal(codexKb(), '');
    assert.deepEqual(permissions(agyGrant()).allow, []);
  }
});

test('agyGrant denies every write without a folder, and allows only the folder with one', () => {
  assert.deepEqual(permissions(agyGrant()).deny, ['write_file(*)', 'command(*)']);
  assert.ok(!agyGrant().includes('--sandbox'));
  const granted = agyGrant('/repo');
  assert.ok(granted.includes('--sandbox'));
  assert.deepEqual(permissions(granted).deny, ['command(*)']);
  assert.ok(permissions(granted).allow.includes('write_file(/repo)'));
});

test('with Cartographer each agent gets the listed tools and none that can delete', () => {
  writeFileSync(config, JSON.stringify({ mcpServers: { cartographer: { url: 'http://kb' } } }));
  assert.ok(claudeKb().at(-1).split(',').includes('mcp__cartographer__search'));
  assert.match(codexKb(), /tools\.search\.approval_mode=approve/);
  assert.ok(permissions(agyGrant()).allow.includes('mcp(cartographer/search)'));
  for (const tool of TOOLS) assert.doesNotMatch(tool, /delete|move|batch|secret|artifact_write/);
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
