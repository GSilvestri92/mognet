// The hook as Codex runs it: a child process, with fake Claude and agy, a stubbed local server and made-up transcripts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = mkdtempSync(join(tmpdir(), 'mognet-codex-'));
after(() => rmSync(home, { recursive: true, force: true }));
const hook = fileURLToPath(new URL('../hook.mjs', import.meta.url));
const state = join(home, '.mognet');
const log = join(home, 'calls.log');
const transcript = join(home, 'rollout.jsonl');
const stub = join(home, 'stub.mjs');

mkdirSync(state);
// Every program the hook starts is recorded here instead of being run.
writeFileSync(stub, `
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
childProcess.spawn = (command, args) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), unref() {}, kill() {} });
  let prompt = '';
  child.stdin.on('data', (d) => (prompt += d));
  child.stdin.on('end', () => {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ command, args: args.join(' '), prompt }) + '\\n');
    if (process.env.FAKE_FAIL) { child.stderr.end(command + ' broke'); return setImmediate(() => child.emit('close', 3)); }
    child.stdout.end(JSON.stringify(command === 'claude'
      ? { type: 'result', result: 'claude says perché', session_id: 'c1' }
      : { event: 'result', result: { status: 'SUCCESS', response: 'agy says so', conversation_id: 'a1' } }));
    child.stdout.on('end', () => child.emit('close', 0));
  });
  return child;
};
syncBuiltinESMExports();
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/api/chat')) {
    if (process.env.FAKE_FAIL) throw new Error('ollama is off');
    return { ok: true, json: async () => ({ message: { role: 'assistant', content: 'local answer' } }) };
  }
  if (!process.env.FAKE_CHOICE) throw new Error('no decision model');
  return { ok: true, json: async () => ({ answers: { to: { choice: process.env.FAKE_CHOICE, confidence: Number(process.env.FAKE_SURE ?? 0.9) }, level: { choice: process.env.FAKE_LEVEL ?? 'normal', confidence: 0.9 } } }) };
};
`);
const quota = (codex, claude = 80, gemini = 90, sonnet = 90) => writeFileSync(join(state, 'quota.json'), JSON.stringify({
  claude: { at: Date.now(), rows: [{ window: 'session', left: claude }] },
  codex: { at: Date.now(), rows: [{ window: '5 hours', left: codex }] },
  agy: { at: Date.now(), rows: [{ window: 'Gemini Models', left: gemini }, { window: 'Claude and GPT models', left: sonnet }] },
}));
const TUI = { source: 'cli', originator: 'codex-tui' };
const ANSWER = { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [] } };
const written = (payload, ...more) => writeFileSync(transcript, [{ type: 'session_meta', payload }, ...more].map((l) => JSON.stringify(l) + '\n').join(''));

function send(prompt, env = {}, extra = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MOGNET_.*|CLAUDE.*|CODEX.*|NODE_OPTIONS|NODE_TEST_CONTEXT)$/i.test(name)));
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, hook, 'codex'], {
    encoding: 'utf8',
    input: JSON.stringify({ session_id: 's1', turn_id: 't1', transcript_path: transcript, cwd: home, hook_event_name: 'UserPromptSubmit', model: 'm', permission_mode: 'default', prompt, ...extra }),
    env: { ...base, HOME: home, USERPROFILE: home, FAKE_CHOICE: 'gemini', ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout) : null;
}
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const forget = () => rmSync(join(state, 'hook.json'), { force: true });

beforeEach(() => {
  for (const file of [log, join(state, 'config.json')]) rmSync(file, { force: true });
  forget();
  written(TUI);
  quota(90);
});

test('a first prompt that fits Gemini is blocked with its answer, read-only', () => {
  const out = send('search the web for the latest news');
  assert.deepEqual(Object.keys(out), ['decision', 'reason', 'systemMessage']);
  assert.equal(out.decision, 'block');
  assert.equal(out.systemMessage, '\x1b[1mGemini answered, through mognet. Nothing went wrong.\x1b[0m\n\nagy says so\n');
  assert.match(out.reason, /^\[mognet: agy \/ gemini-4-neon-medium - nimble 0\.90\. Read-only.*start with "codex:" to ask Codex\.\]$/);
  assert.match(calls()[0].args, /"deny":\["write_file\(\*\)","command\(\*\)"\]/);
});

test('Codex keeps its own work, project work, doubts and requests to coordinate agents', () => {
  for (const env of [{ FAKE_CHOICE: 'codex' }, { FAKE_CHOICE: 'claude' }, { FAKE_SURE: '0.79' }, { FAKE_CHOICE: '' }]) {
    forget();
    assert.equal(send('look at this', env), null, JSON.stringify(env));
  }
  for (const prompt of ['ask claude and gemini to compare', 'ask codex and gemini to compare', 'fix the bug in calc.js']) {
    forget();
    assert.equal(send(prompt), null, prompt);
  }
  assert.equal(calls().length, 0);
});

test('when Codex is short of quota Claude answers a review, but project work and doubts stay', () => {
  quota(10);
  const out = send('review this', { FAKE_CHOICE: 'codex' });
  assert.match(out.systemMessage, /^\S+Claude answered, .*\n\nclaude says perché\n$/);
  assert.match(out.reason, /^\[mognet: claude \/ sonnet - nimble 0\.90; codex has 10% left/);
  assert.equal(calls()[0].command, 'claude');
  assert.match(calls()[0].args, /--permission-mode default .*--tools Read,Glob,Grep,WebSearch,WebFetch --allowedTools WebSearch,WebFetch(?!,)/);
  assert.equal(calls()[0].prompt, 'review this');
  for (const env of [{ FAKE_CHOICE: 'claude' }, { FAKE_CHOICE: 'codex', FAKE_SURE: '0.7' }]) {
    forget();
    const kept = send('look at this', env);
    assert.equal(kept.decision, undefined);
    assert.match(kept.systemMessage, /^Codex quota: 10% left\. Elsewhere: Claude 80%, Gemini in agy 90%/);
    assert.equal(kept.hookSpecificOutput, undefined);
  }
  assert.equal(calls().length, 1);
});

test('follow-ups resume the conversation, and "codex:" returns to Codex with the last exchange', () => {
  send('search the web');
  send('and yesterday?', { FAKE_CHOICE: 'codex' });
  assert.match(calls()[1].args, /--conversation a1/);
  const out = send('codex: what do you think?');
  assert.equal(out.decision, undefined);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /talking to agy[\s\S]*and yesterday\?[\s\S]*agy says so/);
  assert.equal(send('search the web'), null);
  assert.equal(calls().length, 2);
});

test('only the first prompt is routed, whether or not the transcript shows an answer', () => {
  assert.equal(send('look at this', { FAKE_CHOICE: 'codex' }), null);
  assert.equal(send('search the web'), null);
  forget(); // a session from before the hook, or resumed after being forgotten
  written(TUI, ANSWER);
  assert.equal(send('search the web'), null);
  assert.equal(calls().length, 0);
});

test('a request to change files returns to Codex even with work on, and nobody else ever writes', () => {
  writeFileSync(join(state, 'config.json'), '{"work":"on"}');
  quota(10);
  assert.equal(send('fix the bug in calc.js').decision, undefined);
  forget();
  send('search the web');
  assert.match(send('fix the bug in calc.js').hookSpecificOutput.additionalContext, /agy says so/);
  assert.equal(calls().length, 1);
});

test('only people in the CLI, the editor or the desktop app are routed', () => {
  for (const meta of [TUI, { source: 'vscode', originator: 'codex_vscode' }, { source: 'vscode', originator: 'Codex Desktop' }]) {
    forget();
    written(meta);
    assert.equal(send('search the web').decision, 'block', JSON.stringify(meta));
  }
  const before = calls().length;
  quota(10);
  for (const meta of [{ source: 'exec', originator: 'codex_exec' }, { source: 'exec', originator: 'Codex Desktop' }, { source: 'vscode', originator: 'Claude Code' },
    { source: { subagent: 'review' }, originator: 'codex-tui' }, { source: 'cli' }, { originator: 'codex-tui' }, null]) {
    forget();
    written(meta);
    assert.equal(send('search the web'), null, JSON.stringify(meta));
  }
  for (const text of ['', 'not json\n', '{"type":"other"}\n']) {
    writeFileSync(transcript, text);
    assert.equal(send('search the web'), null, text);
  }
  written(TUI);
  assert.equal(send('search the web', {}, { transcript_path: null }), null);
  assert.equal(send('search the web', {}, { transcript_path: join(home, 'missing') }), null);
  assert.equal(send('search the web', {}, { agent_id: 'a', agent_type: 'default' }), null);
  assert.equal(send('search the web', { MOGNET_CHILD: '1' }), null);
  assert.equal(send('search the web', { MOGNET_HOOK: 'off' }), null);
  assert.equal(calls().length, before);
});

const said = (role, text, phase) => ({ type: 'response_item', payload: { type: 'message', role, ...(phase && { phase }), content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
const talk = (question, answer) => [said('user', '# AGENTS.md instructions for x'), said('user', question), said('assistant', 'let me look', 'commentary'), said('assistant', answer, 'final_answer')];

test('naming a model sends it the prompt with Codex\'s last exchange, even in the middle of a session', () => {
  written(TUI, ...talk('old question', 'old answer'), ...talk('is v26 the LTS?', 'yes, v26'), said('user', '<environment_context>x</environment_context>'));
  const out = send('Claude: do you agree?');
  assert.match(out.systemMessage, /Claude answered/);
  assert.match(out.reason, /you named it/);
  const [{ command, prompt, args }] = calls();
  assert.equal(command, 'claude');
  assert.match(args, /--permission-mode default/);
  assert.match(prompt, /talking to Codex\. Last request:\nis v26 the LTS\?\n\n.*:\nyes, v26\n\nThe request now:\ndo you agree\?$/);
  assert.doesNotMatch(prompt, /old|let me look|AGENTS|environment/);
  send('claude: sure?');
  assert.match(calls()[1].args, /--resume c1/);
  assert.equal(calls()[1].prompt, 'sure?');
  send('gemini: and you?');
  assert.match(calls()[2].args, /talking to claude through mognet[\s\S]*sure\?[\s\S]*claude says perché[\s\S]*and you\?/);
  assert.match(send('codex: go on').hookSpecificOutput.additionalContext, /agy says so/);
});

test('a named model is asked on the first prompt too, read-only, without the router', () => {
  send('claude: fix the bug in calc.js', { FAKE_CHOICE: 'codex', FAKE_LEVEL: 'hard' });
  assert.match(calls()[0].args, /--model opus/);
  assert.equal(calls()[0].prompt, 'fix the bug in calc.js');
  assert.doesNotMatch(calls()[0].args, /Edit|acceptEdits/);
  forget();
  assert.equal(send('local:8080 does not answer', { FAKE_CHOICE: 'codex' }), null);
  assert.match(send('claude: [Image #1] what is it?').reason, /cannot pass images/);
  assert.equal(calls().length, 1);
});

test('a private prompt or exchange goes to a named local model but not to a cloud one', () => {
  written(TUI, ...talk('my password=hunter2, is it strong?', 'no'));
  assert.match(send('claude: do you agree?').reason, /^Not sent: the last exchange looks private.*"local:"/);
  assert.match(send('local: do you agree?').systemMessage, /local answer/);
  assert.match(send('gemini: do you agree?').reason, /^Not sent: the last exchange/);
  assert.match(send('codex: go on').systemMessage, /not passed to Codex/);
  forget();
  written(TUI, ...talk('hi', 'hello'));
  assert.match(send('claude: my password=hunter2').reason, /^Not sent: this looks private/);
  assert.equal(calls().length, 0);
});

test('when the exchange cannot be read or the named model fails, nobody else answers', () => {
  written(TUI, ANSWER);
  assert.match(send('claude: do you agree?').reason, /could not read Codex's last answer/);
  assert.equal(calls().length, 0);
  written(TUI, ...talk('hi', 'hello'));
  const out = send('claude: do you agree?', { FAKE_FAIL: '1' });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^claude failed: claude broke[\s\S]*Codex was not asked/);
});

test('a long session is not new, but a model can still be named in it', () => {
  written(TUI, { type: 'x', payload: 'y'.repeat(4100000) }, ...talk('is v26 the LTS?', 'yes, v26'));
  assert.equal(send('search the web'), null);
  assert.match(send('claude: do you agree?').systemMessage, /Claude answered/);
  assert.match(calls()[0].prompt, /yes, v26/);
});

test('outside the terminal the answer is plain text in the reason', () => {
  written({ source: 'vscode', originator: 'codex_vscode' });
  const out = send('search the web');
  assert.deepEqual(Object.keys(out), ['decision', 'reason']);
  assert.match(out.reason, /^agy says so\n\n\[mognet: agy \/ gemini/);
});

test('commands, images, skills and plugins are not routed', () => {
  for (const prompt of ['/status', '!ls', '# Context from my IDE setup', '<task>x</task>', '[Image #1] what is this?', '$deploy now', 'use [$deploy](C:/x) now', 'codex: hello']) {
    forget();
    assert.equal(send(prompt), null, prompt);
  }
  assert.equal(calls().length, 0);
});

test('if the other model fails, Codex answers and the user is told', () => {
  const out = send('search the web', { FAKE_FAIL: '1' });
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /^agy failed \(agy broke\): Codex answers\.$/);
});

test('private text is answered locally and never reaches Codex or another agent by itself', () => {
  assert.match(send('password=hunter2 is it strong?').systemMessage, /The local model answered[\s\S]*local answer/);
  const back = send('codex: hello');
  assert.match(back.systemMessage, /not passed to Codex/);
  assert.doesNotMatch(JSON.stringify(back), /hunter2|local answer/);
  forget();
  const failed = send('password=hunter2 is it strong?', { FAKE_FAIL: '1' });
  assert.equal(failed.decision, 'block');
  assert.match(failed.reason, /Not sent to Codex.*ollama is off.*"codex:"/);
  forget();
  send('search the web');
  assert.match(send('the password is hunter2').reason, /^Not sent: .*"codex:" to send it to Codex/);
  assert.equal(calls().length, 1);
});

test('an unknown harness and malformed input are silent', () => {
  for (const [name, input] of [['other', '{}'], ['codex', 'not json'], ['codex', '{}']]) {
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, hook, name], { encoding: 'utf8', input, env: { ...process.env, HOME: home, USERPROFILE: home, MOGNET_CHILD: '' } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});
