import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-models-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
const installed = {
  nimble: { capabilities: ['decision'] },
  other: { capabilities: ['decision'] },
  'gemma4:12b': { capabilities: ['completion', 'tools'] },
  small: { capabilities: ['completion'] },
  remote: { capabilities: ['completion', 'decision'], remote_host: 'https://ollama.com' },
};
let sent;
let down;
globalThis.fetch = async (url, { body }) => {
  if (down) throw new Error('refused');
  const request = JSON.parse(body);
  sent.push({ path: new URL(url).pathname, ...request });
  const answer = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
  if (url.endsWith('/api/show')) return installed[request.model] ? answer(installed[request.model]) : answer({ error: 'not found' }, 404);
  if (url.endsWith('/api/chat')) return answer({ message: { content: 'hi' } });
  return answer({ answers: { to: { choice: 'local', confidence: 0.9 }, level: { choice: 'normal', confidence: 0.9 } } });
};
const { model, modelFor } = await import('../models.mjs');
const { agents } = await import('../agents.mjs');
const { classify } = await import('../route.mjs');
const { STATE_DIR, readJson, writeJson } = await import('../config.mjs');
const settings = join(STATE_DIR, 'config.json');
const log = console.log;
after(() => { console.log = log; });

beforeEach(() => {
  sent = [];
  down = false;
  console.log = () => {};
  writeJson(settings, { work: 'on' });
});

test('without a choice the standard models are used', () => {
  assert.equal(modelFor('decision'), 'nimble');
  assert.equal(modelFor('local'), 'gemma4:12b');
  writeJson(settings, { decisionModel: 3, localModel: '' });
  assert.equal(modelFor('decision'), 'nimble');
  assert.equal(modelFor('local'), 'gemma4:12b');
});

test('the chosen models decide and answer, and the other settings stay', async () => {
  await model('decision', 'other');
  await model('local', 'small');
  assert.deepEqual(readJson(settings), { work: 'on', decisionModel: 'other', localModel: 'small' });
  sent = [];
  assert.equal((await classify('x')).reason, 'other 0.90');
  await agents.local('hello', { cwd: home });
  assert.deepEqual(sent.map((s) => [s.path, s.model]), [['/v1/systemone', 'other'], ['/api/chat', 'small']]);
});

test('a model that is missing, cannot do the job or runs elsewhere is refused, and nothing changes', async () => {
  for (const [role, name, why] of [['decision', 'gemma4:12b', /does not list "decision"/], ['local', 'nimble', /does not list "completion"/],
    ['local', 'absent', /ollama pull absent/], ['local', 'remote', /Ollama's servers/], ['decision', 'clef:cloud', /Ollama's servers/],
    ['local', 'big:120b-cloud', /Ollama's servers/], ['decision', 'off', /usage/], ['other', 'x', /usage/]]) {
    await assert.rejects(model(role, name), why, `${role} ${name}`);
  }
  down = true;
  await assert.rejects(model('local', 'small'), /start the Ollama app/);
  assert.deepEqual(readJson(settings), { work: 'on' });
});

test('a cloud model written by hand in the settings or named for one request gets nothing', async () => {
  writeJson(settings, { decisionModel: 'clef:cloud', localModel: 'big:120b-cloud' });
  assert.match((await classify('x')).reason, /no decision: .*Ollama's servers/);
  await assert.rejects(agents.local('hello', { cwd: home }), /Ollama's servers/);
  await assert.rejects(agents.local('hello', { cwd: home, model: 'big:cloud' }), /Ollama's servers/);
  assert.equal(sent.length, 0);
});

test('without a local model its requests stay with Claude and private ones are not sent', async () => {
  await model('local', 'off');
  assert.deepEqual(await classify('x'), { to: 'claude', level: 'normal', reason: 'rule: no local model' });
  assert.equal((await classify('password=hunter2')).to, 'local');
  sent = [];
  await assert.rejects(agents.local('password=hunter2', { cwd: home }), /no local model/);
  assert.equal(sent.length, 0);
});
