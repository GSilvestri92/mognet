// One agent is enough, whichever it is.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { decision } from '../../fixtures/decision.mjs';
import { installAgents, temporaryHome } from '../../fixtures/home.mjs';
import { quotas } from '../../fixtures/quotas.mjs';

temporaryHome('installed');
const { chooseDefault, defaultAgent } = await import('../../src/agents/installed.mjs');
const { runAgent } = await import('../../src/agents/agents.mjs');
const { availability, quotaCache } = await import('../../src/routing/availability.mjs');
const { classify } = await import('../../src/routing/classify.mjs');
const { route } = await import('../../src/routing/route.mjs');
const { STATE_DIR, writeJson } = await import('../../src/config.mjs');

const only = (...names) => { process.env.PATH = installAgents(...names); };
const picks = (choice, confidence = 0.9) => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: decision(choice, confidence) }) }); };
beforeEach(() => { writeJson(join(STATE_DIR, 'config.json'), {}); quotas(); });

test('the default is the first one installed, or the one chosen while it is installed', (t) => {
  t.mock.method(console, 'log', () => {});
  for (const [names, expected] of [[['claude', 'codex', 'agy'], 'claude'], [['agy', 'codex'], 'codex'], [['agy'], 'agy'], [[], null]]) {
    only(...names);
    assert.equal(defaultAgent(), expected);
  }
  only('claude', 'codex');
  chooseDefault('codex');
  assert.equal(defaultAgent(), 'codex');
  assert.throws(() => chooseDefault('agy'), /not installed/);
  assert.throws(() => chooseDefault('toString'), /usage/);
  only('claude');
  assert.equal(defaultAgent(), 'claude');
});

test('with a single agent every request for an agent goes to it, whatever the router says', async () => {
  for (const name of ['claude', 'codex', 'agy']) {
    only(name);
    for (const choice of ['claude', 'codex', 'gemini']) {
      picks(choice);
      assert.equal((await route('x')).to, name, `${choice} with ${name}`);
    }
    picks('codex', 0.1);
    assert.equal((await route('x')).to, name);
    picks('local');
    assert.equal((await route('x')).to, 'local');
    globalThis.fetch = async () => { throw new Error('off'); };
    assert.equal((await route('x')).to, name);
  }
});

test('project work of a default other than Claude moves when its quota is short, but not in its own hook', async () => {
  only('codex', 'agy');
  picks('claude');
  quotas({ codex: 5, google: 60 });
  assert.equal((await route('x')).model, 'claude-sonnet-5-5-medium');
  assert.equal((await route('x', { home: 'codex', cached: true })).to, 'codex');
  only('agy');
  quotas({ gemini: 5, google: 60 });
  assert.equal((await route('x')).model, 'claude-sonnet-5-5-medium');
});

test('the program a prompt is typed in keeps it even when its command is not found', async () => {
  only('codex');
  picks('claude');
  assert.equal((await classify('x', { home: 'claude' })).to, 'claude');
});

test('an agent that is not installed has no quota and cannot run', async () => {
  only('codex');
  assert.deepEqual(Object.keys(quotaCache()), ['codex']);
  assert.equal((await availability('claude')).left, null);
  await assert.rejects(runAgent('agy', 'x', { cwd: STATE_DIR }), { message: 'Antigravity is not installed', syscall: 'spawn' });
});

test('with no agent, private text and local tasks still work and the rest says what to install', async () => {
  only();
  assert.equal((await route('password=hunter2')).to, 'local');
  picks('local');
  assert.equal((await route('x')).to, 'local');
  picks('claude');
  await assert.rejects(route('x'), /install Claude Code, Codex or Antigravity/);
});
