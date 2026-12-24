import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { decision } from '../../fixtures/decision.mjs';
import { quotas } from '../../fixtures/quotas.mjs';
import { temporaryHome } from '../../fixtures/home.mjs';

temporaryHome('route');
let answers;
globalThis.fetch = async () => {
  if (!answers) throw new Error('no network in tests');
  return { ok: true, json: async () => ({ answers }) };
};
const { route, takeOver } = await import('../../src/routing/route.mjs');
const { quota } = await import('../../src/agents/quota.mjs');
const { STATE_DIR, writeJson } = await import('../../src/config.mjs');

const cacheFile = join(STATE_DIR, 'quota.json');
let read;
for (const who of Object.keys(quota)) quota[who] = async () => { read.push(who); throw new Error('no CLI in tests'); };
beforeEach(() => { answers = undefined; read = []; quotas(); });

test('the difficulty chooses the model, and a doubtful one counts as normal', async () => {
  for (const [who, level, sure, model, effort] of [
    ['claude', 'simple', 0.9, 'haiku'], ['claude', 'normal', 0.9, 'sonnet'], ['claude', 'hard', 0.6, 'opus'], ['claude', 'hard', 0.59, 'sonnet'],
    ['codex', 'simple', 0.9, 'gpt-6-luna', 'medium'], ['codex', 'simple', 0.59, 'gpt-6.2-sol', 'medium'], ['codex', 'hard', 0.9, 'gpt-6.3-astra', 'high'],
    ['gemini', 'simple', 0.9, 'gemini-4-hydrogen-low'], ['gemini', 'normal', 0.9, 'gemini-4-neon-medium'], ['gemini', 'hard', 0.9, 'gemini-4-carbon-high'],
    ['local', 'hard', 0.9, undefined]]) {
    answers = decision(who, 0.9, level, sure);
    const got = await route('x');
    assert.deepEqual([got.model, got.effort], [model, effort], `${who} ${level} ${sure}`);
  }
});

test('the difficulty holds when quota moves the request', async () => {
  answers = decision('claude', 0.9, 'hard');
  quotas({ claude: 5, codex: 90, gemini: 0, google: 50 });
  assert.equal((await route('x')).model, 'claude-opus-5-5-medium');
  quotas({ claude: 5, codex: 90, gemini: 0, google: 5 });
  assert.equal((await route('x')).model, 'gpt-6.3-astra');
  answers = decision('claude', 0.9, 'simple');
  assert.equal((await route('x', { work: true })).model, 'gpt-6-luna');
});

test('the reserve is 20%: at 20 the choice stays, at 19 it moves', async () => {
  answers = decision('codex', 0.9);
  quotas({ claude: 90, codex: 20, gemini: 90, google: 90 });
  assert.equal((await route('x')).to, 'codex');
  quotas({ claude: 90, codex: 19, gemini: 90, google: 90 });
  assert.equal((await route('x')).to, 'claude');
});

test('Claude short of quota falls back to Claude Sonnet in agy, then to Codex', async () => {
  answers = decision('claude', 0.9);
  quotas({ claude: 5, codex: 90, gemini: 0, google: 50 });
  assert.deepEqual(await route('x'), { to: 'agy', model: 'claude-sonnet-5-5-medium', level: 'normal', reason: 'nimble 0.90; claude has 5% left' });
  quotas({ claude: 5, codex: 90, gemini: 90, google: 10 });
  assert.equal((await route('x')).to, 'codex');
});

test('under the reserve everywhere, the one with most left is used; with nothing left it stops', async () => {
  answers = decision('claude', 0.9);
  quotas({ claude: 3, codex: 12, gemini: 0, google: 7 });
  assert.equal((await route('x')).to, 'codex');
  quotas({ claude: 9, codex: 2, gemini: 0, google: 7 });
  assert.equal((await route('x')).to, 'claude');
  quotas({ claude: 0, codex: 0, gemini: 0, google: 0 });
  await assert.rejects(route('x'), /no quota left/);
});

test('an unreadable quota does not move the prompt', async () => {
  answers = decision('codex', 0.9);
  writeFileSync(cacheFile, '{"cod');
  assert.equal((await route('x')).to, 'codex');
  assert.deepEqual(read, ['codex']);
});

// Weekly windows as [left, hours to the reset]; `tight` adds a 5-hour window with that much left.
function weeks(all, at = Date.now()) {
  const rows = (group, [value, hours, tight = 90]) => [
    { window: `${group}week`, left: value, resetsAt: Date.now() + hours * 3600000 }, { window: `${group}5 hours`, left: tight }];
  const { claude, codex, gemini, google } = { claude: [90, 120], codex: [90, 120], gemini: [90, 120], google: [90, 120], ...all };
  writeJson(cacheFile, { claude: { at, rows: rows('', claude) }, codex: { at, rows: rows('', codex) },
    agy: { at, rows: [...rows('Gemini Models, ', gemini), ...rows('Claude and GPT models, ', google)] } });
}

test('weekly quota about to expire is used first', async () => {
  answers = decision('claude', 0.9);
  weeks({ codex: [70, 23.5] });
  assert.deepEqual(await route('x'), { to: 'codex', model: 'gpt-6.2-sol', effort: 'medium', level: 'normal', reason: 'nimble 0.90; codex resets in 24h with 70% left' });
  weeks({ google: [50, 47] });
  assert.equal((await route('x')).model, 'claude-sonnet-5-5-medium');
});

test('it stays when the reset is far or past, little is left, a window is short, or its own quota expires too', async () => {
  answers = decision('claude', 0.9);
  for (const all of [{ codex: [90, 49] }, { codex: [90, -1] }, { codex: [49, 10] }, { codex: [90, 10, 19] }, { codex: [90, 10], claude: [60, 10] }]) {
    weeks(all);
    assert.equal((await route('x')).to, 'claude', JSON.stringify(all));
  }
});

test('expiring quota never moves rules, doubts, file changes, or a prompt for Claude in the hook', async () => {
  weeks({ codex: [90, 10], google: [90, 10] });
  assert.equal((await route('ask codex and gemini to compare')).to, 'claude');
  assert.equal((await route('x')).to, 'claude'); // no decision
  answers = decision('codex', 0.5);
  assert.equal((await route('x')).to, 'claude');
  answers = decision('claude', 0.9);
  assert.equal((await route('fix the bug in a.js')).to, 'claude');
  assert.equal((await route('x', { write: true })).to, 'claude');
  assert.equal((await route('x', { cached: true, home: 'claude' })).to, 'claude');
  assert.equal((await route('x')).to, 'agy');
});

test('expiring quota moves a Gemini request to Claude but not to Codex', async () => {
  answers = decision('gemini', 0.9);
  weeks({ codex: [90, 10] });
  assert.equal((await route('x')).to, 'agy');
  weeks({ codex: [90, 10], claude: [90, 10] });
  assert.equal((await route('x')).to, 'claude');
});

test('when the choice is short, a fallback about to expire comes first', async () => {
  answers = decision('claude', 0.9);
  weeks({ claude: [10, 100] });
  assert.equal((await route('x')).to, 'agy');
  weeks({ claude: [10, 100], codex: [90, 10] });
  assert.equal((await route('x')).to, 'codex');
});

test('takeover checks the workers in order and preserves both agy pools', async () => {
  const chosen = (claude, codex, gemini, google) => {
    quotas({ claude, codex, gemini, google });
    return takeOver('hard', { cached: true });
  };
  assert.equal((await chosen(16, 20, 90, 90)).to, 'codex');
  assert.deepEqual(await chosen(16, 19, 20, 90), { to: 'agy', model: 'gemini-4-carbon-high', level: 'hard' });
  assert.deepEqual(await chosen(16, 19, 19, 20), { to: 'agy', model: 'claude-opus-5-5-medium', level: 'hard' });
  assert.equal(await chosen(16, 19, 19, 19), null);
  assert.equal(await chosen(20, 90, 90, 90), null);
});

test('takeover reads agy once even if neither pool can be read', async () => {
  writeJson(cacheFile, {
    claude: { at: Date.now(), rows: [{ window: 'session', left: 5 }] },
    codex: { at: Date.now(), rows: [{ window: '5 hours', left: 5 }] },
  });
  assert.equal(await takeOver('hard'), null);
  assert.deepEqual(read, ['agy']);
});
