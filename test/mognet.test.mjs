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
const { wantsWrite, risks, parse, resolveWrite, setAuto, reset } = await import('../chat.mjs');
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

test('auto mode flag parses and allows edits without prompting while keeping read-only and local safe', async () => {
  assert.deepEqual(parse(['--auto', '--to', 'claude', 'fix', 'calc.js']), {
    options: { auto: true, to: 'claude' },
    prompt: 'fix calc.js',
  });

  let asked = false;
  const confirm = async () => ((asked = true), true);

  // Auto mode grants write without calling confirm, even on risky cwds or Codex.
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'fix the bug in calc.js', s: { cwd: temp }, auto: true, cwdRisks: ['the branch is main'], confirm }), true);
  assert.equal(await resolveWrite({ name: 'codex', prompt: 'do it', s: { cwd: temp }, auto: true, cwdRisks: ['the branch is main'], confirm }), true);
  assert.equal(asked, false);

  // --read-only always overrides auto mode, and local never writes.
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'fix the bug in calc.js', s: { cwd: temp, write: true }, options: { readOnly: true }, auto: true, cwdRisks: [], confirm }), false);
  assert.equal(await resolveWrite({ name: 'local', prompt: 'summarize this confidential note', s: { cwd: temp }, auto: true, cwdRisks: [], confirm }), false);

  // Without auto mode, write-intent still asks for confirmation.
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'fix the bug in calc.js', s: { cwd: temp }, auto: false, cwdRisks: [], confirm }), true);
  assert.equal(asked, true);
});

test('setAuto toggles persisted auto state and updates open sessions, reset clears it', () => {
  const statePath = join(temp, '.mognet', 'session.json');
  mkdirSync(join(temp, '.mognet'), { recursive: true });
  writeFileSync(statePath, JSON.stringify({
    current: 'claude',
    sessions: { claude: { id: 'c1', cwd: temp, write: false }, local: { id: 'local', cwd: temp, write: false } },
  }));

  setAuto(true);
  let saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.auto, true);
  assert.equal(saved.sessions.claude.write, true);
  assert.equal(saved.sessions.local.write, false);

  setAuto(false);
  saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.auto, false);
  assert.equal(saved.sessions.claude.write, false);

  setAuto(true);
  reset();
  saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.auto, undefined);
  assert.deepEqual(saved.sessions, {});
});

test('chat --auto and /auto on|off work interactively without calling any model', () => {
  const statePath = join(temp, '.mognet', 'session.json');
  const runChat = (args, input) => execFileSync(process.execPath, [join(root, 'mognet.mjs'), 'chat', ...args], {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  runChat(['--auto'], '/exit\n');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).auto, true);

  runChat([], '/auto off\n/exit\n');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).auto, false);

  runChat([], '/auto on\n/exit\n');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).auto, true);

  const sessionOut = execFileSync(process.execPath, [join(root, 'mognet.mjs'), 'session'], { encoding: 'utf8' });
  assert.match(sessionOut, /auto mode: on/);
});
