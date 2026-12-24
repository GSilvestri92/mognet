import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-route-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
let asked;
let answers;
globalThis.fetch = async () => {
  asked++;
  if (!answers) throw new Error('no network in tests');
  return { ok: true, json: async () => ({ answers }) };
};
const { classify, isNewTask, isPrivate, left, route } = await import('../route.mjs');
const { quota } = await import('../quota.mjs');
const { STATE_DIR, writeJson } = await import('../config.mjs');

const cacheFile = join(STATE_DIR, 'quota.json');
let read;
for (const who of Object.keys(quota)) quota[who] = async () => { read.push(who); throw new Error('no CLI in tests'); };
const picks = (choice, confidence, level = 'normal', sure = 0.9) => { answers = { to: { choice, confidence }, level: { choice: level, confidence: sure } }; };
function quotas({ claude, codex, gemini, google }, at = Date.now()) {
  const row = (window, value) => (value === undefined ? [] : [{ window, left: value }]);
  writeJson(cacheFile, {
    claude: { at, rows: row('session', claude) },
    codex: { at, rows: row('5 hours', codex) },
    agy: { at, rows: [...row('Gemini Models, Weekly', gemini), ...row('Claude and GPT models, Weekly', google)] },
  });
}
beforeEach(() => { asked = 0; answers = undefined; read = []; quotas({ claude: 90, codex: 90, gemini: 90, google: 90 }); });

test('written secrets, tokens, keys, IBAN, tax codes and private words are private', () => {
  for (const text of ['password=hunter2', 'DB_PASSWORD=hunter2', '"password": "hunter2"', 'la password è hunter2', 'api key: abc', `ghp_${'a'.repeat(36)}`,
    `sk-${'a'.repeat(30)}`, '-----BEGIN RSA PRIVATE KEY-----', 'IT60X0542811101000000123456', 'IT60 X054 2811 1010 0000 0123 456', 'RSSMRA80A01H501U', 'dati riservati', 'confidential']) {
    assert.ok(isPrivate(text), text);
  }
});

test('talking about passwords and tokens is not private', () => {
  for (const text of ['why does the password reset fail?', 'the token is expired', 'la password è sbagliata', 'count the tokens', 'IT department', 'explain RSA private keys']) {
    assert.ok(!isPrivate(text), text);
  }
});

test('private text and requests to coordinate agents are decided without asking the model', async () => {
  assert.equal((await classify('password=hunter2')).to, 'local');
  assert.equal((await classify('ask codex and gemini to compare')).reason, 'rule: coordinates other agents');
  assert.equal(asked, 0);
});

test('without a decision model the prompt goes to Claude', async () => {
  assert.equal((await classify('search the web')).to, 'claude');
  assert.equal(await isNewTask('a', 'b'), false);
});

test('leaving Claude needs 0.6, 0.8 for the local model, or the confidence asked for', async () => {
  for (const [choice, confidence, options, expected] of [['codex', 0.59, {}, 'claude'], ['codex', 0.6, {}, 'codex'], ['gemini', 0.6, {}, 'agy'],
    ['local', 0.79, {}, 'claude'], ['local', 0.8, {}, 'local'], ['codex', 0.79, { sure: 0.8 }, 'claude'], ['codex', 0.8, { sure: 0.8 }, 'codex']]) {
    picks(choice, confidence);
    assert.equal((await classify('x', options)).to, expected, `${choice} ${confidence}`);
  }
});

test('a request that needs the KB leaves the local model only when a KB is on', async () => {
  picks('local', 0.99);
  assert.equal((await classify('riassumi la pagina della kb')).to, 'local');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"cartographer":{"url":"http://kb"}}}');
  writeJson(join(STATE_DIR, 'config.json'), { kb: 'read' });
  assert.equal((await classify('riassumi la pagina della kb')).to, 'claude');
});

test('a new task is suggested from 0.85', async () => {
  answers = { fresh: { noul: 0.84 } };
  assert.equal(await isNewTask('a', 'b'), false);
  answers = { fresh: { noul: 0.85 } };
  assert.equal(await isNewTask('a', 'b'), true);
});

test('the difficulty chooses the model, and a doubtful one counts as normal', async () => {
  for (const [who, level, sure, model, effort] of [
    ['claude', 'simple', 0.9, 'haiku'], ['claude', 'normal', 0.9, 'sonnet'], ['claude', 'hard', 0.6, 'opus'], ['claude', 'hard', 0.59, 'sonnet'],
    ['codex', 'simple', 0.9, 'gpt-6-luna', 'medium'], ['codex', 'simple', 0.59, 'gpt-6.2-sol', 'medium'], ['codex', 'hard', 0.9, 'gpt-6.3-astra', 'high'],
    ['gemini', 'simple', 0.9, 'gemini-4-hydrogen-low'], ['gemini', 'normal', 0.9, 'gemini-4-neon-medium'], ['gemini', 'hard', 0.9, 'gemini-4-carbon-high'],
    ['local', 'hard', 0.9, undefined]]) {
    picks(who, 0.9, level, sure);
    const got = await route('x');
    assert.deepEqual([got.model, got.effort], [model, effort], `${who} ${level} ${sure}`);
  }
});

test('the difficulty holds when quota moves the request', async () => {
  picks('claude', 0.9, 'hard');
  quotas({ claude: 5, codex: 90, gemini: 0, google: 50 });
  assert.equal((await route('x')).model, 'claude-opus-5-5-medium');
  quotas({ claude: 5, codex: 90, gemini: 0, google: 5 });
  assert.equal((await route('x')).model, 'gpt-6.3-astra');
  picks('claude', 0.9, 'simple');
  assert.equal((await route('x', { work: true })).model, 'gpt-6-luna');
});

test('the reserve is 20%: at 20 the choice stays, at 19 it moves', async () => {
  picks('codex', 0.9);
  quotas({ claude: 90, codex: 20, gemini: 90, google: 90 });
  assert.equal((await route('x')).to, 'codex');
  quotas({ claude: 90, codex: 19, gemini: 90, google: 90 });
  assert.equal((await route('x')).to, 'claude');
});

test('Claude short of quota falls back to Claude Sonnet in agy, then to Codex', async () => {
  picks('claude', 0.9);
  quotas({ claude: 5, codex: 90, gemini: 0, google: 50 });
  assert.deepEqual(await route('x'), { to: 'agy', model: 'claude-sonnet-5-5-medium', level: 'normal', reason: 'nimble 0.90; claude has 5% left' });
  quotas({ claude: 5, codex: 90, gemini: 90, google: 10 });
  assert.equal((await route('x')).to, 'codex');
});

test('under the reserve everywhere, the one with most left is used; with nothing left it stops', async () => {
  picks('claude', 0.9);
  quotas({ claude: 3, codex: 12, gemini: 0, google: 7 });
  assert.equal((await route('x')).to, 'codex');
  quotas({ claude: 9, codex: 2, gemini: 0, google: 7 });
  assert.equal((await route('x')).to, 'claude');
  quotas({ claude: 0, codex: 0, gemini: 0, google: 0 });
  await assert.rejects(route('x'), /no quota left/);
});

test('an unreadable quota does not move the prompt', async () => {
  picks('codex', 0.9);
  writeFileSync(cacheFile, '{"cod');
  assert.equal((await route('x')).to, 'codex');
  assert.deepEqual(read, ['codex']);
});

test('left reads again after five minutes, never when only the cache is wanted, and ignores other groups', async () => {
  quotas({ claude: 40 }, Date.now() - 300001);
  assert.equal(await left('claude', '', { cached: true }), 40);
  assert.deepEqual(read, []);
  assert.equal(await left('claude'), null);
  assert.deepEqual(read, ['claude']);
  quotas({ gemini: 40, google: 10 });
  assert.equal(await left('agy', 'Gemini'), 40);
  assert.equal(await left('agy', 'Nothing'), null);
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
  picks('claude', 0.9);
  weeks({ codex: [70, 23.5] });
  assert.deepEqual(await route('x'), { to: 'codex', model: 'gpt-6.2-sol', effort: 'medium', level: 'normal', reason: 'nimble 0.90; codex resets in 24h with 70% left' });
  weeks({ google: [50, 47] });
  assert.equal((await route('x')).model, 'claude-sonnet-5-5-medium');
});

test('it stays when the reset is far or past, little is left, a window is short, or its own quota expires too', async () => {
  picks('claude', 0.9);
  for (const all of [{ codex: [90, 49] }, { codex: [90, -1] }, { codex: [49, 10] }, { codex: [90, 10, 19] }, { codex: [90, 10], claude: [60, 10] }]) {
    weeks(all);
    assert.equal((await route('x')).to, 'claude', JSON.stringify(all));
  }
});

test('expiring quota never moves rules, doubts, file changes, or a prompt for Claude in the hook', async () => {
  weeks({ codex: [90, 10], google: [90, 10] });
  assert.equal((await route('ask codex and gemini to compare')).to, 'claude');
  assert.equal((await route('x')).to, 'claude'); // no decision
  picks('codex', 0.5);
  assert.equal((await route('x')).to, 'claude');
  picks('claude', 0.9);
  assert.equal((await route('fix the bug in a.js')).to, 'claude');
  assert.equal((await route('x', { write: true })).to, 'claude');
  assert.equal((await route('x', { cached: true })).to, 'claude');
  assert.equal((await route('x')).to, 'agy');
});

test('expiring quota moves a Gemini request to Claude but not to Codex', async () => {
  picks('gemini', 0.9);
  weeks({ codex: [90, 10] });
  assert.equal((await route('x')).to, 'agy');
  weeks({ codex: [90, 10], claude: [90, 10] });
  assert.equal((await route('x')).to, 'claude');
});

test('when the choice is short, a fallback about to expire comes first', async () => {
  picks('claude', 0.9);
  weeks({ claude: [10, 100] });
  assert.equal((await route('x')).to, 'agy');
  weeks({ claude: [10, 100], codex: [90, 10] });
  assert.equal((await route('x')).to, 'codex');
});
