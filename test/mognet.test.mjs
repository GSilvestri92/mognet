// No model, vendor CLI or network is called: CI spends nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'mognet-'));
after(() => rmSync(temp, { recursive: true, force: true }));
// Every state and settings file goes to a throwaway home.
process.env.HOME = process.env.USERPROFILE = temp;
globalThis.fetch = async () => { throw new Error('no network in tests'); };

const { classify, isNewTask } = await import('../route.mjs');
const { wantsWrite, risks } = await import('../chat.mjs');
const { agyGrant, claudeKb, codexKb } = await import('../kb.mjs');

test('private text stays local without asking any model', async () => {
  assert.equal((await classify('log in with password=hunter2')).to, 'local');
  assert.equal((await classify('summarize this confidential note')).to, 'local');
  assert.equal((await classify('why does the password reset fail?')).to, 'claude');
});

test('coordinating other agents, or no decision model, goes to Claude', async () => {
  assert.equal((await classify('ask codex and gemini to compare')).reason, 'rule: coordinates other agents');
  assert.equal((await classify('search the web')).to, 'claude');
  assert.equal(await isNewTask('a', 'b'), false);
});

test('requests to change files are recognised', () => {
  for (const p of ['fix the bug in calc.js', 'aggiungi una funzione', 'update the README']) assert.ok(wantsWrite(p), p);
  for (const p of ['why does this test fail?', 'write a haiku', 'spiega il codice']) assert.ok(!wantsWrite(p), p);
});

test('writing is flagged when git could not undo it', () => {
  const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' });
  assert.match(risks(temp)[0], /not a git repository/);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(temp, 'a.txt'), 'a');
  assert.deepEqual(risks(temp), ['there are uncommitted changes', 'the branch is main']);
});

test('agy writes only in the granted folder, and nowhere without a grant', () => {
  const read = (args) => JSON.parse(args.at(-1)).permissions;
  assert.deepEqual(read(agyGrant()).deny, ['write_file(*)', 'command(*)']);
  assert.ok(!agyGrant().includes('--sandbox'));
  const granted = agyGrant('/repo');
  assert.ok(granted.includes('--sandbox'));
  assert.deepEqual(read(granted), { allow: ['write_file(/repo)'], deny: ['command(*)'] });
  // No Cartographer configured: nothing is added to the other agents.
  assert.deepEqual(claudeKb(), []);
  assert.equal(codexKb(), '');
});

test('on and off only add and remove the hook', () => {
  const file = join(temp, '.claude', 'settings.json');
  mkdirSync(join(temp, '.claude'));
  const before = { model: 'x', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other' }] }] } };
  writeFileSync(file, JSON.stringify(before));
  const mognet = (command) => execFileSync(process.execPath, [join(root, 'mognet.mjs'), command], { encoding: 'utf8' }).trim();
  assert.equal(mognet('status'), 'mognet is off');
  mognet('on');
  assert.equal(mognet('status'), 'mognet is on');
  mognet('off');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before);
});

test('the hook never blocks a prompt', () => {
  const out = execFileSync(process.execPath, [join(root, 'hook.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(out, '');
});
