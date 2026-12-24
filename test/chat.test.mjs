import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { execFileSync } from 'node:child_process';

const home = mkdtempSync(join(tmpdir(), 'mognet-chat-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
process.env.PATH = home;
globalThis.fetch = async () => { throw new Error('no network in tests'); };

const { ask, chat, parse, reset, session, setAuto, turn } = await import('../chat.mjs');
const { agents } = await import('../agents.mjs');
const { load, save } = await import('../state.mjs');
const { STATE_DIR, writeJson } = await import('../config.mjs');
const cwd = process.cwd();
const file = join(STATE_DIR, 'session.json');
const calls = [];
for (const name of Object.keys(agents)) {
  agents[name] = async (prompt, s) => {
    calls.push({ name, prompt, ...s });
    s.id ??= name + '-id';
    s.model ??= 'small';
    if (prompt === 'fail') throw new Error('agent failed');
    return 'ok';
  };
}

beforeEach(() => {
  calls.length = 0;
  save(cwd, { sessions: {} });
  const cache = {};
  for (const name of ['codex', 'claude', 'agy']) cache[name] = { at: Date.now(), rows: [{ window: 'x', left: 90 }] };
  writeJson(join(STATE_DIR, 'quota.json'), cache);
});

test('ask rejects unknown options, missing values, invalid destinations and blank prompts before dispatch', async () => {
  for (const args of [['--typo', 'hi'], ['--to'], ['--model'], ['--model', '--new', 'hi'],
    ['--to', '--', 'hi'], ['--to', 'constructor', 'hi'], ['--to', 'local', '  ']]) {
    await assert.rejects(ask(args));
  }
  await assert.rejects(turn('', { to: 'codex' }), /usage/);
  assert.equal(calls.length, 0);
});

test('parse accepts auto and treats everything after -- as prompt text', () => {
  assert.deepEqual(parse(['--auto', '--to', 'claude', 'fix', 'calc.js', '--', '--bad', '--new']), {
    options: { auto: true, to: 'claude' }, prompt: 'fix calc.js --bad --new',
  });
});

test('private first prompts route locally and a forced cloud destination requires yes on every turn', async () => {
  await turn('confidential');
  assert.equal(calls[0].name, 'local');
  await assert.rejects(turn('confidential', { to: 'codex' }), /private/);
  await turn('confidential', { to: 'codex', auto: true }, (question) => {
    assert.equal(question, 'This looks private. Send it to codex? [y/N] ');
    return true;
  });
  const before = load(cwd);
  await assert.rejects(turn('secret=abc', {}, () => false), /private/);
  await assert.rejects(turn('confidential'), /private/);
  assert.equal(calls.length, 2);
  assert.deepEqual(load(cwd), before);
});

test('a destination named by the user gets the model for the difficulty, once per conversation', async () => {
  const offline = globalThis.fetch;
  let choice = 'hard';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: { level: { choice, confidence: 0.9 }, fresh: { noul: 0 } } }) });
  try {
    await turn('x', { to: 'codex' });
    choice = 'simple';
    await turn('y');
    await turn('z', { to: 'claude' });
    await turn('w', { new: true, to: 'codex', model: 'mine' });
  } finally {
    globalThis.fetch = offline;
  }
  assert.deepEqual(calls.map((c) => [c.model, c.effort]), [['gpt-6.3-astra', 'high'], ['gpt-6.3-astra', 'high'], ['haiku', undefined], ['mine', undefined]]);
});

test('auto is effective for cloud turns only and does not become consent', async () => {
  await ask(['--auto', '--to', 'codex', 'hello']);
  assert.equal(calls[0].write, true);
  assert.equal(load(cwd).sessions.codex.write, false);
  await ask(['--to', 'local', 'hello']);
  assert.equal(calls[1].write, false);
  setAuto(false);
  await ask(['--to', 'codex', 'hello']);
  assert.equal(calls[2].id, 'codex-id');
  assert.equal(calls[2].model, 'gpt-6.2-sol');
  assert.equal(calls[2].write, false);
});

test('explicit consent survives auto toggles and ask --read-only revokes it only for the chosen agent', async () => {
  for (const to of ['claude', 'codex']) await turn('fix a.js', { to }, () => true);
  setAuto(true);
  setAuto(false);
  await turn('hello');
  assert.equal(calls.at(-1).write, true);
  setAuto(true);
  await ask(['--read-only', 'hello']);
  assert.equal(calls.at(-1).write, false);
  const state = load(cwd);
  assert.equal(state.auto, false);
  assert.equal(state.sessions.codex.write, false);
  assert.equal(state.sessions.claude.write, true);
});

test('Codex --write without confirmation sends nothing even with auto enabled', async () => {
  await assert.rejects(turn('hello', { to: 'codex', write: true, auto: true }), /nothing sent/);
  assert.equal(calls.length, 0);
});

test('failed turns preserve state and successful --new replaces only the current folder conversations', async () => {
  save(home, { auto: true, sessions: {} });
  await turn('hi', { to: 'claude', auto: true });
  const before = readFileSync(file, 'utf8');
  await assert.rejects(ask(['--read-only', 'fail']), /agent failed/);
  await assert.rejects(ask(['--new', '--to', 'local', 'fail']), /agent failed/);
  assert.equal(readFileSync(file, 'utf8'), before);
  await ask(['--new', '--to', 'local', 'ok']);
  assert.deepEqual(Object.keys(load(cwd).sessions), ['local']);
  assert.equal(load(cwd).auto, true);
  reset();
  assert.deepEqual(load(cwd), { sessions: {} });
  assert.equal(load(home).auto, true);
});

test('reset archives damaged state and --new cannot silently overwrite it', async () => {
  writeFileSync(file, '{');
  await assert.rejects(ask(['--new', '--to', 'local', 'hi']), /node mognet.mjs new/);
  assert.equal(calls.length, 0);
  reset();
  assert.equal(readFileSync(file + '.bad', 'utf8'), '{');
  assert.deepEqual(load(cwd), { sessions: {} });
});

function interactive(args, input) {
  const script = `
    globalThis.fetch = () => { throw new Error('no network'); };
    const { agents } = await import('./agents.mjs');
    for (const name of Object.keys(agents)) agents[name] = () => { throw new Error('unexpected call'); };
    const { chat } = await import('./chat.mjs');
    console.error = console.log;
    await chat(process.argv.slice(1));
  `;
  return execFileSync(process.execPath, ['--input-type=module', '-e', script, '--', ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
}

test('chat rejects ask flags, positional arguments and invalid toggles without changing state', async () => {
  for (const arg of ['--write', '--full', '--new', 'hello']) await assert.rejects(chat([arg]), /usage/);
  await turn('hello', { to: 'codex' });
  const before = load(cwd);
  const output = interactive([], '/auto\n/auto on extra\n/write typo\n/to codex\n/exit\n');
  assert.match(output, /usage: \/auto/);
  assert.match(output, /usage: \/write/);
  assert.match(output, /usage: node mognet.mjs ask/);
  assert.doesNotMatch(output, /unexpected call/);
  assert.deepEqual(load(cwd), before);
});

test('chat toggles auto separately from /write and --read-only revokes all folder consent', () => {
  save(cwd, { current: 'codex', sessions: { claude: { write: true }, codex: { write: false } } });
  interactive(['--auto'], '/exit\n');
  assert.equal(load(cwd).auto, true);
  interactive([], '/auto off\n/write on\n/exit\n');
  assert.equal(load(cwd).auto, false);
  assert.equal(load(cwd).sessions.codex.write, true);
  interactive([], '/auto on\n/exit\n');
  assert.equal(load(cwd).auto, true);
  interactive(['--read-only'], '/exit\n');
  assert.equal(load(cwd).auto, false);
  assert.equal(load(cwd).sessions.claude.write, false);
  assert.equal(load(cwd).sessions.codex.write, false);
});

test('session shows only the current folder and its auto status', (t) => {
  save(home, { sessions: { claude: { id: 'hidden' } } });
  save(cwd, { auto: true, current: 'codex', sessions: { codex: { cwd, id: 'visible' } } });
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  session();
  assert.match(lines.join(' '), /auto mode: on.*codex.*auto-write/);
  assert.doesNotMatch(lines.join(' '), /hidden/);
});

test('--write sends a prompt the router gave to the local model to Claude, unless it is private', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: { to: { choice: 'local', confidence: 0.95 }, simple: { noul: 0 } } }) });
  try {
    await turn('summarize this', { write: true }, () => true);
    assert.equal(calls[0].name, 'claude');
    await assert.rejects(turn('summarize this confidential note', { new: true, write: true }, () => true), /local model cannot edit/);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});
