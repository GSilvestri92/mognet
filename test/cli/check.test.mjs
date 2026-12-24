import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { quotas } from '../../fixtures/quotas.mjs';
import { temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('check');

const { check } = await import('../../src/cli/check.mjs');
const { parse } = await import('../../src/cli/chat.mjs');
const { turn } = await import('../../src/cli/turn.mjs');
const { agents } = await import('../../src/agents/agents.mjs');
const { quota } = await import('../../src/agents/quota.mjs');
const { load, save } = await import('../../src/state.mjs');
const { STATE_DIR, writeJson } = await import('../../src/config.mjs');
for (const who of Object.keys(quota)) quota[who] = async () => { throw new Error('no CLI in tests'); };
let calls;
let reply;
for (const name of Object.keys(agents)) agents[name] = async (prompt, s) => { calls.push({ name, prompt, ...s }); s.id = `${name}-id`; return reply(name); };

beforeEach(() => { calls = []; reply = () => 'OK'; quotas(); save(process.cwd(), { sessions: {} }); });
const exchange = (name, s = {}, more = {}) => ({ name, prompt: 'why?', answer: 'because', s: { cwd: home, ...s }, ...more });

test('a failed quota read is attempted only once per eligible provider', async (t) => {
  writeJson(join(STATE_DIR, 'quota.json'), {});
  const reads = [];
  for (const who of Object.keys(quota)) {
    t.mock.method(quota, who, async () => {
      reads.push(who);
      throw new Error('unavailable');
    });
  }
  await assert.rejects(check(exchange('claude')), /no other model family/);
  assert.deepEqual(reads.sort(), ['agy', 'codex']);
  assert.equal(calls.length, 0);
});

test('the checker belongs to another family and has most quota left', async () => {
  quotas({ claude: 95, codex: 80, gemini: 60 });
  assert.equal((await check(exchange('codex'))).to, 'claude');
  assert.equal((await check(exchange('claude'))).to, 'codex');
  assert.equal((await check(exchange('agy'))).to, 'claude');
  assert.equal((await check(exchange('agy', { model: 'claude-sonnet-5-5-medium' }))).to, 'codex');
});

test('quota about to expire is used first, and under 20% nobody checks', async () => {
  quotas({ codex: 95, gemini: 60 }, { soon: 'agy' });
  assert.equal((await check(exchange('claude'))).to, 'agy');
  quotas({ codex: 19, gemini: 19 });
  await assert.rejects(check(exchange('claude')), /no other model family has 20%/);
  assert.equal(calls.length, 1);
});

test('the checker is read-only, starts clean and sees the request and the answer', async () => {
  await check(exchange('claude', { id: 'old', write: true, model: 'opus' }));
  const { prompt, ...session } = calls[0];
  assert.deepEqual(session, { name: 'codex', cwd: home, write: false, model: 'gpt-6.2-sol', effort: 'medium' });
  await check(exchange('claude', { level: 'hard' }));
  assert.equal(calls[1].model, 'gpt-6.3-astra');
  assert.match(prompt, /<request>\nwhy\?\n<\/request>[^]*<answer>\nbecause\n<\/answer>/);
});

test('private text and local answers need a yes', async () => {
  for (const e of [exchange('local'), exchange('claude', {}, { answer: 'password=hunter2' })]) {
    await assert.rejects(check(e), /private/);
    await assert.rejects(check(e, () => false), /private/);
    assert.equal(calls.length, 0);
    await check(e, () => true);
    assert.equal(calls.pop().prompt.includes(e.answer), true);
  }
});

test('uncommitted changes are added only when the answer could edit files', async () => {
  const cwd = join(home, 'repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('init');
  writeFileSync(join(cwd, 'a.txt'), 'before\n');
  git('add', '.');
  git('commit', '-m', 'x');
  writeFileSync(join(cwd, 'a.txt'), 'after\n');
  await check(exchange('claude', { cwd }));
  assert.doesNotMatch(calls[0].prompt, /\+after/);
  await check(exchange('claude', { cwd, write: true }));
  assert.match(calls[1].prompt, /\+after/);
  writeFileSync(join(cwd, 'a.txt'), 'password=hunter2\n');
  await assert.rejects(check(exchange('claude', { cwd, write: true })), /private/);
});

test('a text too long for agy is cut, and the result says so', async () => {
  quotas({ codex: 0 });
  const result = await check(exchange('claude', {}, { answer: 'x'.repeat(30000) }));
  assert.equal(result.cut, true);
  assert.ok(calls[0].prompt.length < 22000);
});

test('--check runs after the answer is saved, and its failure does not lose it', async (t) => {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', (line) => out.push(line));
  assert.deepEqual(parse(['--check', 'hi']), { options: { check: true }, prompt: 'hi' });
  reply = (name) => { if (name === 'codex') throw new Error('codex is down'); return 'the answer'; };
  await turn('why?', { to: 'claude', check: true });
  assert.ok(out.includes('the answer'));
  assert.ok(out.includes('[not checked: codex is down]'));
  assert.deepEqual(Object.keys(load(process.cwd()).sessions), ['claude']);
  reply = (name) => (name === 'codex' ? 'PROBLEMS\n- wrong' : 'the answer');
  await turn('why?', { check: true });
  assert.match(out.join('\n'), /checked by codex \/ gpt-6\.2-sol ---\nPROBLEMS/);
  assert.equal(load(process.cwd()).current, 'claude');
});
