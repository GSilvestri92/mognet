import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { decision } from '../../fixtures/decision.mjs';
import { temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('classify');
let asked;
let answers;
globalThis.fetch = async () => {
  asked++;
  if (!answers) throw new Error('no network in tests');
  return { ok: true, json: async () => ({ answers }) };
};
const { classify, isNewTask, isPrivate } = await import('../../src/routing/classify.mjs');
const { STATE_DIR, writeJson } = await import('../../src/config.mjs');
beforeEach(() => { asked = 0; answers = undefined; });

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
    answers = decision(choice, confidence);
    assert.equal((await classify('x', options)).to, expected, `${choice} ${confidence}`);
  }
});

test('a request that needs the KB leaves the local model only when a KB is on', async () => {
  answers = decision('local', 0.99);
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

test('invalid model choices keep the home agent and unknown levels count as normal', async () => {
  answers = decision('unknown', 0.99);
  assert.equal((await classify('x', { home: 'codex' })).to, 'codex');
  answers = decision('codex', 0.9, 'unknown');
  assert.equal((await classify('x')).level, 'normal');
});
