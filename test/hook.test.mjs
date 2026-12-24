// The hook runs as Claude Code runs it: a child process, with a fake Codex CLI and a stubbed local server.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = mkdtempSync(join(tmpdir(), 'mognet-hook-'));
after(() => rmSync(home, { recursive: true, force: true }));
const hook = fileURLToPath(new URL('../hook.mjs', import.meta.url));
const state = join(home, '.mognet');
const log = join(home, 'calls.log');
const transcript = join(home, 'transcript.jsonl');
const stub = join(home, 'stub.mjs');

mkdirSync(state);
writeFileSync(join(home, 'codex.mjs'), `
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2).join(' '), prompt: readFileSync(0, 'utf8') }) + '\\n');
if (process.env.FAKE_FAIL) { console.error('codex broke'); process.exit(3); }
console.log('{"type":"thread.started","thread_id":"t1"}\\n{"item":{"type":"agent_message","text":"codex says perché"}}');
`);
writeFileSync(join(home, 'codex.cmd'), `@"${process.execPath}" "%~dp0codex.mjs" %*\r\n`);
writeFileSync(stub, `
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/api/chat')) {
    if (process.env.FAKE_FAIL) throw new Error('ollama is off');
    return { ok: true, json: async () => ({ message: { role: 'assistant', content: 'local answer' } }) };
  }
  if (!process.env.FAKE_CHOICE) throw new Error('no decision model');
  return { ok: true, json: async () => ({ answers: { to: { choice: process.env.FAKE_CHOICE, confidence: Number(process.env.FAKE_SURE ?? 0.9) }, simple: { noul: 0 } } }) };
};
`);
const at = () => Date.now();
const quota = (claude) => writeFileSync(join(state, 'quota.json'), JSON.stringify({
  claude: { at: at(), rows: [{ window: 'session', left: claude }] },
  codex: { at: at(), rows: [{ window: '5 hours', left: 80 }] },
  agy: { at: at(), rows: [{ window: 'Gemini Models', left: 0 }, { window: 'Claude and GPT models', left: 0 }] },
}));
const answered = (tokens, extra = {}) => writeFileSync(transcript, JSON.stringify({ ...extra, message: { usage: { input_tokens: tokens } } }) + '\n');

function send(prompt, env = {}, input) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path|MOGNET_.*|NODE_OPTIONS|NODE_TEST_CONTEXT)$/i.test(name)));
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, hook], {
    encoding: 'utf8',
    input: input ?? JSON.stringify({ session_id: 's1', transcript_path: transcript, cwd: home, prompt }),
    env: { ...base, HOME: home, USERPROFILE: home, PATH: `${home};${process.env.SystemRoot}\\System32`, CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1', FAKE_CHOICE: 'codex', ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout) : null;
}
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

beforeEach(() => {
  for (const file of [log, transcript, join(state, 'hook.json')]) rmSync(file, { force: true });
  quota(90);
});

test('a first prompt that fits Codex is blocked with its answer, and Codex runs read-only', () => {
  const out = send('review this repository');
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^codex says perché\n\n\[mognet: codex - nimble 0\.90/);
  assert.match(calls()[0].args, /-s read-only/);
  assert.equal(calls()[0].prompt, 'review this repository');
});

test('follow-ups resume the same Codex conversation', () => {
  send('review this repository');
  assert.equal(send('and the tests?', { FAKE_CHOICE: 'claude' }).decision, 'block');
  assert.match(calls()[1].args, /exec resume .* t1 -/);
});

test('"claude:" returns to Claude with the last exchange, and Claude keeps the session', () => {
  send('review this repository');
  const out = send('claude: what do you think?');
  assert.equal(out.decision, undefined);
  assert.match(out.hookSpecificOutput.additionalContext, /review this repository[\s\S]*codex says perché/);
  answered(10);
  assert.equal(send('go on'), null);
  assert.equal(calls().length, 1);
});

test('a request to change files goes to Claude, on the first prompt and after Codex', () => {
  assert.equal(send('fix the bug in calc.js'), null);
  send('review this repository');
  assert.match(send('fix the bug in calc.js').hookSpecificOutput.additionalContext, /codex says/);
  assert.equal(calls().length, 1);
});

test('Claude keeps the prompt when chosen, when the router is not sure, or when nothing can decide', () => {
  for (const env of [{ FAKE_CHOICE: 'claude' }, { FAKE_SURE: '0.79' }, { FAKE_CHOICE: '' }]) assert.equal(send('review this', env), null);
  assert.equal(calls().length, 0);
});

test('open Claude sessions, commands, images, automatic turns and scripts are not routed', () => {
  for (const prompt of ['/clear', '!ls', '<task-notification>done</task-notification>', '[Image #1] what is this?', 'claude: hello']) assert.equal(send(prompt), null, prompt);
  assert.equal(send('review this', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), null);
  assert.equal(send('review this', { CLAUDE_CODE_SESSION_ATTENDED: '0' }), null);
  assert.equal(send('review this', { MOGNET_CHILD: '1' }), null);
  assert.equal(send('review this', { MOGNET_HOOK: 'off' }), null);
  answered(10);
  assert.equal(send('review this'), null);
  assert.equal(calls().length, 0);
});

test('if Codex fails, Claude answers and the user is told', () => {
  const out = send('review this repository', { FAKE_FAIL: '1' });
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /codex failed \(codex broke\): Claude answers/);
});

test('private text is answered locally, and is blocked instead of reaching Claude when that fails', () => {
  assert.match(send('password=hunter2 is it strong?').reason, /^local answer/);
  rmSync(join(state, 'hook.json'));
  const out = send('password=hunter2 is it strong?', { FAKE_FAIL: '1' });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /Not sent to Claude.*ollama is off/);
});

test('a private exchange is not passed on when the user returns to Claude', () => {
  send('password=hunter2 is it strong?');
  const out = send('claude: hello');
  assert.match(out.systemMessage, /not passed to Claude/);
  assert.doesNotMatch(JSON.stringify(out), /hunter2|local answer/);
});

test('private text in a Codex conversation is blocked and not sent', () => {
  send('review this repository');
  assert.match(send('the password is hunter2').reason, /^Not sent/);
  assert.equal(calls().length, 1);
});

test('low quota is reported at 19% and not at 20%', () => {
  answered(10);
  quota(20);
  assert.equal(send('hi'), null);
  quota(19);
  const out = send('hi');
  assert.match(out.systemMessage, /Claude quota: 19% left\. Elsewhere: Codex 80%/);
  assert.match(out.hookSpecificOutput.additionalContext, /19%/);
});

test('a large context is reported once every 150000 tokens, without counting subagents', () => {
  answered(149999);
  assert.equal(send('hi'), null);
  answered(150000);
  assert.match(send('hi').systemMessage, /150k tokens/);
  assert.equal(send('hi'), null);
  answered(300000);
  assert.match(send('hi').systemMessage, /300k tokens/);
  answered(900000, { isSidechain: true });
  assert.equal(send('hi', { FAKE_CHOICE: 'claude' }), null);
});

test('malformed input and damaged state files are silent', () => {
  assert.equal(send('', {}, 'not json'), null);
  writeFileSync(join(state, 'hook.json'), '{"sess');
  assert.equal(send('hello', { FAKE_CHOICE: 'claude' }), null);
});

test('only the last 50 sessions are remembered', () => {
  const sessions = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`old${i}`, {}]));
  writeFileSync(join(state, 'hook.json'), JSON.stringify({ sessions }));
  send('hello', { FAKE_CHOICE: 'claude' });
  const kept = Object.keys(JSON.parse(readFileSync(join(state, 'hook.json'), 'utf8')).sessions);
  assert.equal(kept.length, 50);
  assert.ok(kept.includes('s1') && !kept.includes('old10') && kept.includes('old11'));
});
