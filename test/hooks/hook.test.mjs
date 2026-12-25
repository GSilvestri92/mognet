// The hook runs as Claude Code runs it: a child process, with a fake Codex CLI and a stubbed local server.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { quotas } from '../../fixtures/quotas.mjs';
import { fakeProgram, installAgents, temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('hook');
const hook = fileURLToPath(new URL('../../hook.mjs', import.meta.url));
const state = join(home, '.mognet');
const log = join(home, 'calls.log');
const transcript = join(home, 'transcript.jsonl');
const stub = join(home, 'stub.mjs');

mkdirSync(state);
writeFileSync(join(home, 'codex.mjs'), `
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2).join(' ');
// The app server's input stays open: this one stops at once.
const server = args.startsWith('app-server');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt: server ? '' : readFileSync(0, 'utf8') }) + '\\n');
if (server) { console.error('no app server'); process.exit(3); }
if (process.env.FAKE_STOP) { console.log('{"type":"thread.started","thread_id":"t1"}'); console.error('codex stopped'); process.exit(3); }
if (process.env.FAKE_FAIL) { console.error('codex broke'); process.exit(3); }
console.log('{"type":"thread.started","thread_id":"t1"}\\n{"item":{"type":"agent_message","text":"codex says perché"}}');
`);
fakeProgram(home, 'codex', join(home, 'codex.mjs'));
const system = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/bin';
const BARE = [home, installAgents('claude', 'agy'), system].join(delimiter);
writeFileSync(stub, `
import '${new URL('../../fixtures/ollama.mjs', import.meta.url).href}';
`);
const quota = (claude, codex = 80, gemini = 0, sonnet = 0) => quotas({ claude, codex, gemini, google: sonnet });
const answered = (tokens, extra = {}) => writeFileSync(transcript, JSON.stringify({ ...extra, message: { usage: { input_tokens: tokens } } }) + '\n');

function send(prompt, env = {}, input) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path|MOGNET_.*|NODE_OPTIONS|NODE_TEST_CONTEXT)$/i.test(name)));
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, hook], {
    encoding: 'utf8',
    input: input ?? JSON.stringify({ session_id: 's1', transcript_path: transcript, cwd: home, prompt }),
    env: { ...base, HOME: home, USERPROFILE: home, PATH: BARE, CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1', FAKE_CHOICE: 'codex', ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout) : null;
}
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

beforeEach(() => {
  for (const file of [log, transcript, join(state, 'hook.json'), join(state, 'config.json'), join(state, 'handover.json')]) rmSync(file, { force: true });
  rmSync(join(home, '.git'), { recursive: true, force: true });
  quota(90);
});

test('a first prompt that fits Codex is blocked with its answer, and Codex runs read-only', () => {
  const out = send('review this repository');
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^codex says perché\n\n\[mognet: codex \/ gpt-6\.2-sol \/ effort medium - nimble 0\.90/);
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

// A Claude Code transcript that ends with this exchange, among what must not be taken for one.
function talk(question, answer) {
  const user = (content, extra) => ({ type: 'user', message: { role: 'user', content }, ...extra });
  const claude = (text, stop_reason, extra) => ({ type: 'assistant', message: { role: 'assistant', stop_reason, content: [{ type: 'text', text }], usage: { input_tokens: 10 } }, ...extra });
  writeFileSync(transcript, [user('old question'), claude('old answer', 'end_turn'), user('caveat', { isMeta: true }), user(question), claude('let me look', 'tool_use'),
    user([{ type: 'tool_result', content: 'tool output' }]), claude('subagent says', 'end_turn', { isSidechain: true }), claude(answer, 'end_turn')].map((l) => JSON.stringify(l) + '\n').join(''));
}

// The same transcript, with this much context in its last call.
const answeredAlso = (tokens) => writeFileSync(transcript, `${readFileSync(transcript, 'utf8')}${JSON.stringify({ message: { usage: { input_tokens: tokens } } })}\n`);

test('"codex:" sends the prompt to Codex, also from an open Claude session, and follow-ups stay there', () => {
  talk('is v26 the LTS?', 'yes, v26');
  const out = send('Codex: what is wrong here?', { FAKE_CHOICE: 'claude', FAKE_LEVEL: 'hard' });
  assert.match(out.reason, /^codex says perché\n\n\[mognet: codex \/ gpt-6\.3-astra \/ effort high - you named it/);
  assert.match(calls()[0].prompt, /talking to Claude\. Last request:\nis v26 the LTS\?\n\n.*:\nyes, v26\n\nThe request now:\nwhat is wrong here\?$/);
  assert.doesNotMatch(calls()[0].prompt, /old|let me look|tool output|subagent|caveat/);
  send('and here?');
  send('codex: and there?', { FAKE_LEVEL: 'simple' });
  for (const call of calls().slice(1)) assert.match(call.args, /exec resume .*gpt-6\.3-astra.* t1 -/);
});

test('a named agent never gets private text, a private exchange, images or leave to write', () => {
  assert.match(send('codex: password=hunter2').reason, /^Not sent: this looks private.*"local:"/);
  assert.match(send('codex: [Image #1] what is this?').reason, /^Not sent/);
  talk('my password=hunter2, is it strong?', 'no');
  assert.match(send('codex: do you agree?').reason, /^Not sent: the last exchange looks private/);
  answered(10);
  assert.match(send('codex: do you agree?').reason, /could not read Claude's last answer/);
  assert.equal(send('local:8080 does not answer'), null);
  rmSync(transcript);
  assert.equal(calls().length, 0);
  allowWork();
  send('codex: fix the bug in calc.js', { PATH });
  assert.match(calls()[0].args, /-s read-only/);
  quota(16);
  send('codex: fix the bug in calc.js', { PATH });
  assert.match(calls()[1].args, /sandbox_mode=workspace-write/);
});

test('naming another agent passes the last exchange on, unless it was private', () => {
  send('local: tell me a joke');
  send('codex: explain it');
  assert.match(calls()[0].prompt, /tell me a joke[\s\S]*local answer[\s\S]*explain it/);
  send('local: password=hunter2 is it strong?');
  assert.match(send('codex: go on').reason, /^Not sent: the last exchange/);
  assert.equal(calls().length, 1);
  assert.match(send('claude: hello').systemMessage, /not passed to Claude/);
});

test('a named agent that fails is not replaced by Claude, and the open conversation stays', () => {
  send('local: tell me a joke');
  assert.match(send('codex: explain it', { FAKE_FAIL: '1' }).reason, /^codex failed: codex broke[\s\S]*Claude was not asked either/);
  assert.match(send('another one').reason, /^local answer/);
});

test('a follow-up that looks easier does not weaken the model of the work', () => {
  allowWork();
  quota(16);
  send('review this repository', { PATH, FAKE_LEVEL: 'hard' });
  send('fix the typo in calc.js', { PATH, FAKE_LEVEL: 'simple' });
  assert.match(calls()[1].args, /exec resume .*workspace-write.*gpt-6\.3-astra/);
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

const LONG_PROMPT = 'now translate the whole documentation into English';
test('a likely new task is reported in a large conversation only, and never for a short follow-up', () => {
  const sized = (tokens) => { talk('fix the login', 'done'); answeredAlso(tokens); };
  sized(120000);
  assert.match(send(LONG_PROMPT, { FAKE_FRESH: '0.7' }).systemMessage, /looks like a new task.*120k tokens.*"new: <task>"/);
  assert.equal(send(LONG_PROMPT, { FAKE_FRESH: '0.69' }), null);
  assert.equal(send('ok, go on', { FAKE_FRESH: '0.9' }), null);
  assert.equal(send(LONG_PROMPT, { FAKE_CHOICE: '' }), null);
  sized(119999);
  assert.equal(send(LONG_PROMPT, { FAKE_FRESH: '0.9' }), null);
});

test('a large conversation resumed after an hour is reported', () => {
  const ago = (minutes) => ({ timestamp: new Date(Date.now() - minutes * 60000).toISOString() });
  answered(130000, ago(59));
  assert.equal(send('go on'), null);
  answered(130000, ago(125));
  assert.match(send('go on').systemMessage, /After 2h of pause, the 130k tokens/);
  assert.equal(send('<task-notification>done</task-notification>'), null);
  answered(200000, ago(125));
  writeFileSync(transcript, `${readFileSync(transcript, 'utf8')}${JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 27000 } })}\n`);
  assert.equal(send('go on'), null);
  answered(90000, ago(125));
  assert.equal(send('go on'), null);
});

const next = (prompt, env, id = 's2', cwd = home) => {
  rmSync(transcript, { force: true });
  return send(prompt, env, JSON.stringify({ session_id: id, transcript_path: transcript, cwd, prompt }));
};
test('"new:" stops the prompt and hands the essentials to the next conversation, once', () => {
  talk('is v26 the LTS?', 'yes, v26');
  const saved = send('New: upgrade the CI');
  assert.equal(saved.decision, 'block');
  assert.match(saved.reason, /handover saved.*Claude was not called.*\/clear/);
  const out = next('go');
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /handover from your earlier conversation was added/);
  assert.match(out.hookSpecificOutput.additionalContext, /First request:\nold question[\s\S]*is v26 the LTS\?[\s\S]*yes, v26[\s\S]*do now:\nupgrade the CI$/);
  assert.doesNotMatch(out.hookSpecificOutput.additionalContext, /tool output|subagent|caveat/);
  assert.equal(next('go', { FAKE_CHOICE: 'claude' }, 's3'), null);
  assert.equal(calls().length, 0);
});

test('a handover leaves private text out, and a private task is not saved', () => {
  assert.match(send('new: use password=hunter2').reason, /^Not saved/);
  assert.equal(existsSync(join(state, 'handover.json')), false);
  talk('my password=hunter2, is it strong?', 'no');
  assert.match(send('new: go on').reason, /Private text was left out/);
  assert.doesNotMatch(readFileSync(join(state, 'handover.json'), 'utf8'), /hunter2/);
  send('local: password=hunter2 is it strong?');
  send('new:');
  assert.doesNotMatch(readFileSync(join(state, 'handover.json'), 'utf8'), /hunter2|local answer/);
});

test('a handover waits for a prompt of the same agent and project, and expires', () => {
  send('new: upgrade the CI');
  const other = join(home, 'other');
  mkdirSync(other, { recursive: true });
  assert.equal(next('go', { FAKE_CHOICE: 'claude' }, 's2', other), null);
  assert.match(next('codex: review this', {}, 's3').reason, /^codex says/);
  assert.doesNotMatch(calls()[0].prompt, /upgrade the CI/);
  assert.match(next('password=hunter2 is it strong?', {}, 's4').reason, /^local answer/);
  const file = join(state, 'handover.json');
  const saved = readFileSync(file, 'utf8');
  assert.match(next('claude: go', {}, 's5').hookSpecificOutput.additionalContext, /upgrade the CI/);
  writeFileSync(file, saved.replace(/"at":\d+/, `"at":${Date.now() - 3600001}`));
  assert.equal(next('go', { FAKE_CHOICE: 'claude' }, 's6'), null);
});

test('worktrees of a repository share the handover, which names the changed files', () => {
  const repo = join(home, 'repo');
  const tree = join(home, 'tree');
  const link = join(home, 'link'); // another path to the same repository
  mkdirSync(repo);
  symlinkSync(repo, link, 'junction');
  const run = (...args) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], { cwd: repo, stdio: 'ignore' });
  run('init', '-q');
  run('commit', '-q', '--allow-empty', '-m', 'first');
  run('worktree', 'add', '-q', tree);
  writeFileSync(join(repo, 'calc.js'), '');
  next('new: finish it', { PATH }, 's1', link);
  assert.match(next('go', { PATH }, 's2', tree).hookSpecificOutput.additionalContext, /\?\? calc\.js/);
});

test('scripts are not stopped by "new:"', () => {
  assert.equal(send('new: hello', { CLAUDE_CODE_SESSION_ATTENDED: '0' }), null);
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

// Consent to work, a git repository, and git itself in the PATH of the hook.
const git = process.platform === 'win32' ? join(execFileSync('where', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0], '..') : '/usr/bin';
const PATH = [BARE, git].join(delimiter);
function allowWork() {
  writeFileSync(join(state, 'config.json'), '{"work":"on"}');
  execFileSync('git', ['init', '-q', home]);
}

test('with consent and Claude short of quota, Codex does its work with writing and the model for its difficulty', () => {
  allowWork();
  quota(16);
  // Not recognised as a change to files: the router alone names Claude.
  const out = send('make the game ready for production', { FAKE_CHOICE: 'claude', FAKE_LEVEL: 'hard', PATH });
  assert.match(out.reason, /claude has 16% left\. It could edit files and run commands/);
  assert.match(calls()[0].args, /-s workspace-write .*model=gpt-6\.3-astra .*model_reasoning_effort=high/);
  assert.match(calls()[0].prompt, /publish only when the user explicitly asks for it/);
  assert.equal(send('fix the bug in calc.js', { PATH }).decision, 'block');
  assert.match(calls()[1].args, /exec resume .*sandbox_mode=workspace-write.* t1 -/);
  assert.equal(send('Push this branch and open a pull request', { PATH }).decision, 'block');
  assert.match(calls()[2].args, /exec resume .*sandbox_mode=workspace-write.* t1 -/);
  assert.match(calls()[2].prompt, /publish only when the user explicitly asks for it/);
});

test('a read-only Codex conversation gains writing when a change is asked for', () => {
  allowWork();
  quota(16);
  send('review this repository', { PATH });
  assert.match(calls()[0].args, /-s read-only/);
  send('fix the bug in calc.js', { PATH });
  assert.match(calls()[1].args, /exec resume .*sandbox_mode=workspace-write/);
});

test('Codex never writes without consent, outside git, or while Claude has quota', () => {
  quota(16);
  assert.equal(send('fix the bug in calc.js', { PATH }).decision, undefined);
  writeFileSync(join(state, 'config.json'), '{"work":"on"}');
  assert.equal(send('fix the bug in calc.js', { PATH }).decision, undefined);
  allowWork();
  quota(20);
  assert.equal(send('fix the bug in calc.js', { PATH }), null);
  assert.equal(calls().length, 0);
});

test('withdrawn consent takes writing away from an open conversation', () => {
  allowWork();
  quota(16);
  send('fix the bug in calc.js', { PATH });
  writeFileSync(join(state, 'config.json'), '{"work":"off"}');
  send('and the tests?', { PATH });
  assert.match(calls()[1].args, /sandbox_mode=read-only/);
});

test('work that stops halfway is not started again by Claude, and can be resumed', () => {
  allowWork();
  quota(16);
  const out = send('fix the bug in calc.js', { PATH, FAKE_STOP: '1' });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /partly changed/);
  send('continue', { PATH });
  assert.match(calls()[1].args, /exec resume .* t1 -/);
});

test('Claude keeps the work when no worker has quota', () => {
  allowWork();
  quota(16, 19, 19, 19);
  assert.equal(send('make the game ready for production', { FAKE_CHOICE: 'claude', PATH }).decision, undefined);
  assert.equal(calls().length, 0);
});

test('with `work ask` only Codex takes over, through the app server, and later read-only turns can still read', () => {
  allowWork();
  writeFileSync(join(state, 'config.json'), '{"work":"ask"}');
  quota(16, 19, 90, 90);
  assert.equal(send('fix the bug in calc.js', { PATH }).decision, undefined);
  assert.equal(calls().length, 0);
  quota(16);
  // It stops before starting a conversation, so no work was begun and Claude answers.
  assert.match(send('fix the bug in calc.js', { PATH }).systemMessage, /codex failed \(no app server\)/);
  assert.equal(calls()[0].args, 'app-server');
  writeFileSync(join(state, 'hook.json'), JSON.stringify({ sessions: { s1: { to: 'codex', s: { cwd: home, id: 't1', write: true, ask: true, asked: true } } } }));
  writeFileSync(join(state, 'config.json'), '{"work":"off"}');
  send('and the tests?', { PATH });
  assert.match(calls()[1].args, /sandbox_mode=read-only.*approval_policy=never/);
});
