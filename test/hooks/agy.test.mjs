// The hook as agy runs it, twice for a prompt: child processes, with fake Claude and Codex, a stubbed local server and
// made-up transcripts and command lines.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { quotas } from '../../fixtures/quotas.mjs';
import { temporaryHome } from '../../fixtures/home.mjs';
import { typedInAgy } from '../../src/hooks/harness.mjs';

const home = temporaryHome('agy');
const hook = fileURLToPath(new URL('../../hook.mjs', import.meta.url));
const state = join(home, '.mognet');
const sessions = join(state, 'hook.json');
const log = join(home, 'calls.log');
const logs = join(home, '.gemini', 'antigravity-cli', 'brain', 's1', '.system_generated', 'logs');
const stub = join(home, 'stub.mjs');

mkdirSync(state);
// Every program the hook starts is recorded here instead of being run. FAKE_LATE moves the hook's clock forward.
writeFileSync(stub, `
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
if (process.env.FAKE_LATE) process.uptime = () => 24.8;
childProcess.execFileSync = () => {
  if (process.env.FAKE_LINE === 'fails') throw new Error('no powershell');
  // Elsewhere the list of processes, where agy started the hook through a shell.
  return process.platform === 'win32' ? process.env.FAKE_LINE : \`\${process.ppid} 77 sh -c node hook.mjs agy\\n77 1 \${process.env.FAKE_LINE}\\n\`;
};
childProcess.spawn = (command, args) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), unref() {}, kill() {} });
  let prompt = '';
  child.stdin.on('data', (d) => (prompt += d));
  child.stdin.on('end', () => {
    const line = [command, ...args].join(' ');
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ line, prompt }) + '\\n');
    if (process.env.FAKE_FAIL) { child.stderr.end('it broke'); return setImmediate(() => child.emit('close', 3)); }
    child.stdout.end(line.startsWith('codex') ? '{"type":"thread.started","thread_id":"t1"}\\n{"item":{"type":"agent_message","text":"codex says **perché**"}}' : JSON.stringify({ type: 'result', result: 'claude says so', session_id: 'c1' }));
    child.stdout.on('end', () => child.emit('close', 0));
  });
  return child;
};
syncBuiltinESMExports();
import '${new URL('../../fixtures/ollama.mjs', import.meta.url).href}';
`);
const quota = (gemini, sonnet = 80, codex = 80, claude = 80) => quotas({ claude, codex, gemini, google: sonnet });
const written = (...steps) => {
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'transcript_full.jsonl'), steps.map((s) => JSON.stringify(s) + '\n').join(''));
};
const asked = (text) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nthe time\n</ADDITIONAL_METADATA>` });
const said = (content, more = {}) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content, input_tokens: 10, cache_read_tokens: 20, ...more });

const TYPED = '"C:\\Users\\x y\\.local\\bin\\agy.exe"  --model gemini-4-neon-medium';
function run(input, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MOGNET_.*|CLAUDE.*|CODEX.*|NODE_OPTIONS|NODE_TEST_CONTEXT)$/i.test(name)));
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, hook, 'agy'], {
    encoding: 'utf8',
    input: JSON.stringify(input),
    env: { ...base, HOME: home, USERPROFILE: home, FAKE_CHOICE: 'codex', FAKE_LINE: TYPED, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout) : null;
}
const submit = (prompt, env) => run({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: home, prompt }, env);
const invoke = (env, more = {}) => run({ hookEventName: 'PreInvocation', conversationId: 's1', rootConversationId: 's1', cwd: home, invocationNum: 0, initialNumSteps: 1, lastUserInput: 'x', modelName: 'gemini-4-neon-medium', ...more }, env);
// A prompt as agy handles it: the second event only comes if the first refuses nothing.
const send = (prompt, env, more) => submit(prompt, env) ?? invoke(env, more);
const shown = (out) => out.injectSteps[0].errorMessage.userMessage;
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const session = () => JSON.parse(readFileSync(sessions, 'utf8')).sessions.s1;

beforeEach(() => {
  for (const path of [log, sessions, join(home, '.gemini')]) rmSync(path, { recursive: true, force: true });
  quota(90);
});

test('a first prompt that fits Codex waits for the second event, and stops the turn with the answer', () => {
  assert.equal(submit('review this repository'), null);
  assert.equal(calls().length, 0);
  const out = invoke();
  assert.equal(out.terminationBehavior, 'terminate');
  assert.deepEqual(Object.keys(out).sort(), ['injectSteps', 'terminationBehavior']); // agy refuses any other key
  assert.match(shown(out), /^\x1b\[0m\x1b\[1mCodex answered, through mognet[\s\S]*codex says \x1b\[1mperché\x1b\[0m\n\n\[mognet: codex /);
  assert.match(calls()[0].line, /-s read-only/);
  assert.equal(calls()[0].prompt, 'review this repository');
});

test('only the first call after a typed prompt counts', () => {
  submit('review this repository');
  assert.deepEqual(invoke({}, { invocationNum: 1 }), {});
  assert.equal(invoke().terminationBehavior, 'terminate');
  assert.deepEqual(invoke(), {}); // a turn that nobody asked for
  assert.deepEqual(invoke({}, { conversationId: 'child' }), {}); // a subagent
  submit('and the tests?');
  const saved = JSON.parse(readFileSync(sessions, 'utf8'));
  saved.sessions.s1.pending.at -= 61000;
  writeFileSync(sessions, JSON.stringify(saved));
  assert.deepEqual(invoke(), {});
  assert.equal(calls().length, 1);
});

test('follow-ups go to Codex, and "gemini:" or "agy:" returns with the last exchange', () => {
  for (const prefix of ['gemini', 'agy']) {
    rmSync(sessions, { force: true });
    send('review this repository');
    assert.equal(send('and the tests?', { FAKE_CHOICE: 'claude' }).terminationBehavior, 'terminate');
    assert.match(calls().at(-1).line, /exec resume .* t1 -/);
    const out = send(`${prefix}: what do you think?`);
    assert.equal(out.terminationBehavior, undefined);
    assert.match(out.injectSteps[0].systemMessage.systemMessage, /and the tests\?[\s\S]*codex says/);
    assert.deepEqual(send('go on'), {}); // Gemini keeps the session
  }
});

test('Gemini keeps what is its own, project work, doubts, commands and images', () => {
  for (const choice of ['gemini', 'claude', '']) assert.deepEqual(send('do something', { FAKE_CHOICE: choice }), {}, choice);
  rmSync(sessions);
  for (const prompt of ['/help', '!dir', 'look at [Image 1]', 'ask claude and codex to compare', 'fix the bug in a.js']) {
    assert.deepEqual(send(prompt), {}, prompt);
    rmSync(sessions);
  }
  assert.equal(calls().length, 0);
});

test('private text is answered in the first event, so that it never enters the conversation', () => {
  const out = submit('rewrite: password = hunter2');
  assert.deepEqual(Object.keys(out).sort(), ['decision', 'reason']);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /The local model answered[\s\S]*local answer/);
  assert.equal(submit('shorter').decision, 'deny'); // so do its follow-ups
  const back = send('gemini: hello');
  assert.match(shown(back), /private exchange with the local model was not passed to Gemini/);
  assert.doesNotMatch(JSON.stringify(back), /hunter2|local answer/);
});

test('private text is refused, not let through, when the local model fails or is late', () => {
  assert.match(submit('rewrite: password = hunter2', { FAKE_FAIL: '1' }).reason, /^Not sent to Gemini.*ollama is off.*"gemini:"/);
  const late = submit('rewrite: password = hunter2', { FAKE_LATE: '1' });
  assert.equal(late.decision, 'deny');
  assert.match(late.reason, /did not answer in the 30 seconds/);
});

test('private text is refused when the state cannot be saved', () => {
  mkdirSync(sessions);
  assert.equal(submit('rewrite: password = hunter2').decision, 'deny');
  assert.equal(submit('rewrite: password = hunter2', { FAKE_FAIL: '1' }).decision, 'deny');
});

test('private text never goes to a named cloud model, and nothing private is saved for the second event', () => {
  assert.match(submit('codex: password = hunter2').reason, /looks private, and codex is a cloud model/);
  assert.equal(calls().length, 0);
  assert.equal(submit('gemini: password = hunter2'), null); // the user's yes
  assert.deepEqual(invoke(), {});
  assert.equal(session().pending, undefined);
});

test('a named model gets Gemini\'s last answer, not its steps in between', () => {
  written(asked('old'), said('old answer'), asked('how does it work?'), said('let me look', { tool_calls: [{ name: 'read_file' }] }), { type: 'GENERIC', status: 'DONE', content: 'file' }, said('it works so'));
  assert.equal(send('claude: is that right?').terminationBehavior, 'terminate');
  assert.match(calls()[0].line, /^claude|claude\.exe/);
  assert.match(calls()[0].prompt, /talking to Gemini[\s\S]*how does it work\?[\s\S]*it works so[\s\S]*is that right\?$/);
  assert.doesNotMatch(calls()[0].prompt, /ADDITIONAL_METADATA|let me look|old answer/);
});

test('an open conversation is not routed, and a transcript that cannot be understood stops a named model', () => {
  written(asked('hello'), said('hi'));
  assert.deepEqual(send('review this repository'), {});
  written({ type: 'PLANNER_RESPONSE', status: 'DONE' });
  assert.match(shown(send('codex: is that right?')), /could not read Gemini's last answer/);
  assert.equal(calls().length, 0);
});

test('if Codex fails, Gemini answers and the user is told', () => {
  const out = send('review this repository', { FAKE_FAIL: '1' });
  assert.equal(out.terminationBehavior, undefined);
  assert.match(shown(out), /^codex failed \(it broke\): Gemini answers\.$/);
});

test('low quota is about the models in use, and lists the others', () => {
  quota(15, 70, 60, 50);
  assert.equal(shown(send('gemini: hello')), 'Gemini quota: 15% left. Elsewhere: Claude 50%, Codex 60%, Claude in agy 70%.');
  assert.deepEqual(send('gemini: hello', {}, { modelName: 'claude-sonnet-5-5-medium' }), {});
  quota(90, 10);
  assert.deepEqual(send('gemini: hello'), {});
  assert.match(shown(send('gemini: hello', {}, { modelName: 'claude-sonnet-5-5-medium' })), /^Claude in agy quota: 10% left\. Elsewhere: .*Gemini in agy 90%/);
});

test('a large context counts cached tokens too', () => {
  written(asked('hello'), said('hi', { input_tokens: 1000, cache_read_tokens: 159000 }));
  assert.match(shown(send('go on')), /holds 160k tokens/);
  assert.deepEqual(send('go on'), {});
});

test('programs are left alone: agy -p, its server, and mognet\'s own calls', () => {
  for (const env of [{ FAKE_LINE: 'agy.exe -p "review this"' }, { FAKE_LINE: '' }, { FAKE_LINE: 'fails' }]) {
    assert.equal(submit('review this repository', env), null);
    assert.deepEqual(invoke(env), {});
  }
  assert.equal(submit('review this repository', { MOGNET_CHILD: '1' }), null);
  assert.equal(submit('rewrite: password = hunter2', { MOGNET_HOOK: 'off' }), null);
  assert.equal(calls().length, 0);
});

test('a person is typing only in agy\'s own terminal', () => {
  for (const line of [TYPED, 'agy', '/home/x/.local/bin/agy --model m', 'C:\\x\\agy.exe -i "review -p this"', 'agy.exe -c', 'agy.exe --add-dir C:\\x --prompt-interactive hi']) assert.equal(typedInAgy(line), true, line);
  for (const line of ['', 'node x.mjs', 'agy.exe -p hi', 'agy.exe --model m --print=hi', 'agy.exe --prompt hi', 'agy.exe acp', 'agy.exe server run', 'agy.exe --hub', 'agy.exe --input-format stream-json', '"C:\\x\\language_server.exe" --agy']) assert.equal(typedInAgy(line), false, line);
});

test('"new:" is refused before it enters the conversation, and the next one gets the handover', () => {
  written(asked('is v26 the LTS?'), said('yes, v26'));
  const saved = submit('new: upgrade the CI');
  assert.equal(saved.decision, 'deny');
  assert.match(saved.reason, /handover saved/);
  rmSync(logs, { recursive: true });
  const other = { session_id: 's2', conversationId: 's2' };
  assert.equal(run({ hook_event_name: 'UserPromptSubmit', cwd: home, prompt: 'go', ...other }), null);
  const { injectSteps } = invoke({}, other);
  assert.match(injectSteps.at(-1).systemMessage.systemMessage, /yes, v26[\s\S]*upgrade the CI$/);
  assert.equal(calls().length, 0);
});
