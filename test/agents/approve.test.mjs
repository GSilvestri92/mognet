// Which requests of Codex reach the user, and the app-server conversation with a fake Codex. No window is opened.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fakeProgram, temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('approve');
const folder = join(home, 'project');
mkdirSync(join(folder, '.git'), { recursive: true });
mkdirSync(join(home, 'elsewhere'));
symlinkSync(join(home, 'elsewhere'), join(folder, 'link'), 'junction');

const { dialog, inside, onlyReads, question, visible } = await import('../../src/agents/approve.mjs');
const { codexAsking } = await import('../../src/agents/codex.mjs');
const windows = { skip: process.platform !== 'win32' };
// As Codex 0.180 writes it.
const quoted = (text) => (text.includes("'") ? '"' + text.replace(/["\\$\x60]/g, '\\$&') + '"' : "'" + text + "'");
const shell = (text) => '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command ' + quoted(text);

test('paths outside the folder, behind links, or in protected folders are not inside', windows, () => {
  for (const path of ['a.txt', 'new/deep/a.txt', join(folder, 'a.txt'), '.']) assert.ok(inside(folder, path), path);
  for (const path of ['../a.txt', 'link/a.txt', join(home, 'project2', 'a'), 'D:\\a', '.git/config', '.GIT/hooks/x', 'sub/.git/config', '.codex/config.toml', '.claude/settings.json', 'GIT~1/config', '.git::$INDEX_ALLOCATION/config']) {
    assert.ok(!inside(folder, path), path);
  }
});

test('one plain read of the folder is not asked', windows, () => {
  for (const text of ['Get-Content -LiteralPath a.txt', 'Get-ChildItem', 'rg -n hello src', 'git status --short', 'git log --oneline -5', 'Get-Content -LiteralPath a.js,b.js', "Get-Content 'my file.txt'", "Get-Content 'src\\a.js'", `Get-Content ${folder}\\a.txt`]) {
    assert.ok(onlyReads(shell(text), folder), text);
  }
});

test('anything that could do more than read the folder is asked', windows, () => {
  for (const text of ['node a.js', 'Get-Content a.txt; node a.js', 'Get-Content a.txt | node', 'Get-Content a > b', 'Get-Content $(node a.js)', 'Get-Content $env:TOKEN', 'Get-Content env:TOKEN',
    'Get-Content ../a.txt', 'Get-Content C:\\a.txt', 'Get-Content ~/a.txt', 'Get-Content \\\\server\\a', 'Get-Content a,\\\\server\\a', 'Get-Content link/a.txt', 'Get-Content a,link/b', "Get-Content 'a,link/b'", "Get-Content 'C:\\a.txt'", "Get-Content 'a'; node 'b'", 'Get-Content .git/config', 'Get-Content -Path:C:\\a',
    'rg --pre node x', 'rg x --pre=node', 'git push', 'git diff --output=a', 'git -c core.pager=x log', 'git diff --ext-diff', 'Get-Content a\nnode b', 'Get-Content a\u2019b', "Get-Content a'b'", '']) {
    assert.ok(!onlyReads(shell(text), folder), text);
  }
  assert.ok(!onlyReads('Get-Content a.txt', folder));
  assert.ok(!onlyReads(shell('Get-Content a.txt').replace('C:\\\\Windows', 'C:\\\\project'), folder));
});

const request = (command, more) => ({ method: 'item/commandExecution/requestApproval', params: { kind: 'command', command: shell(command), cwd: folder, ...more } });
test('the question shows the command, and only repeatable ones can be remembered', windows, () => {
  assert.equal(question(request('git status'), undefined, folder), null);
  const q = question(request('npm test', { reason: 'to check' }), undefined, folder);
  assert.deepEqual([q.text, q.reason], ['npm test', 'to check']);
  assert.ok(q.key);
  for (const text of ['git push', 'git merge x', 'npm publish', 'gh pr create']) assert.equal(question(request(text), undefined, folder).key, undefined, text);
  // Reads leave the list when they come with something more.
  for (const more of [{ kind: 'writeStdin' }, { networkApprovalContext: { host: 'x' } }, { reason: 'without sandbox' }, { cwd: home }]) assert.ok(question(request('git status', more), undefined, folder));
});

test('file changes are asked when one is elsewhere, moved elsewhere, or unknown', windows, () => {
  const ask = (changes, params = {}) => question({ method: 'item/fileChange/requestApproval', params }, changes && { changes }, folder);
  const change = (path, move) => ({ path, kind: { type: 'update', move_path: move ?? null } });
  assert.equal(ask([change(join(folder, 'a'))]), null);
  assert.match(ask([change(join(folder, 'a')), change(join(home, 'b'))]).text, /b$/);
  assert.ok(ask([change(join(folder, 'a'), join(home, 'b'))]));
  assert.ok(ask([change(join(folder, 'a'))], { grantRoot: home }));
  assert.ok(ask(undefined));
});

const posix = { skip: process.platform === 'win32' };
test('on macOS and Linux only one plain read of the folder is not asked', posix, () => {
  const run = (text, program = '/bin/zsh') => `${program} -lc ${quoted(text)}`;
  for (const text of ['cat a.txt', 'ls -la', 'rg -n hello src', 'git status --short', "cat 'my file.txt'", `cat ${folder}/a.txt`]) assert.ok(onlyReads(run(text), folder), text);
  assert.ok(onlyReads('/usr/bin/bash -lc ls', folder));
  for (const text of ['node a.js', 'cat a; node b', 'cat a | sh', 'cat a > b', 'cat $(node a.js)', 'cat $HOME/a', 'cat ../a', 'cat /etc/passwd', 'cat ~/a', 'cat link/a.txt', 'cat *', 'cat .git/config', 'cat a\\ b',
    'grep -f/etc/passwd x', 'grep -rR x', 'wc --files0-from=a', 'rg --pre node x', 'find . -delete', 'git push', 'git diff --output=a', 'cat a\nnode b', '']) assert.ok(!onlyReads(run(text), folder), text);
  for (const program of ['bash', './bash', '/tmp/bash']) assert.ok(!onlyReads(run('ls', program), folder), program);
  assert.ok(!inside(folder, '.GIT/config') && !inside(folder, 'link/a') && inside(folder, 'new/a'));
});

test('each system has its window, where only a clear yes is a yes', () => {
  const request = { title: 'Codex wants to run a command', text: 'rm "$HOME" <b>\r\nnext', details: 'Folder: x', repeat: true, wait: 300000 };
  const always = 'Allow in this conversation';
  const mac = dialog(request, 'darwin');
  assert.deepEqual(mac.args.slice(2), ['Codex wants to run a command\n\nrm "$HOME" <b>\nnext\n\nFolder: x', 'yes', '300']);
  assert.deepEqual([mac.read(0, 'Allow once'), mac.read(0, always), mac.read(0, 'no'), mac.read(1, ''), mac.read(null, 'Allow once')], ['once', 'always', 'no', 'no', 'no']);
  assert.equal(dialog({ ...request, text: 'x'.repeat(3000) }, 'darwin'), null);
  assert.equal(dialog({ ...request, text: 'x\n'.repeat(40) }, 'darwin'), null);
  const linux = dialog(request, 'linux');
  assert.ok(linux.input.includes('rm "$HOME" <b>') && !linux.args.join(' ').includes('HOME'));
  assert.deepEqual([linux.read(0, ''), linux.read(1, always), linux.read(1, ''), linux.read(5, ''), linux.read(null, '')], ['once', 'always', 'no', 'no', 'no']);
  const once = dialog({ ...request, repeat: false }, 'linux');
  assert.ok(!once.args.join(' ').includes(always));
  assert.equal(once.read(1, always), 'no');
  const windowsOne = dialog(request, 'win32');
  assert.deepEqual([windowsOne.read(0, 'once'), windowsOne.read(0, 'always'), windowsOne.read(0, 'x')], ['once', 'always', 'no']);
});

test('hidden characters are written out', () => {
  assert.equal(visible('a\u202eb\u0000\nc'), 'a\\u{202e}b\\u{0}\r\nc');
});

// A Codex that asks for each command in its prompt and answers with the decisions it got.
const log = join(home, 'log');
writeFileSync(join(home, 'fake.mjs'), `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = (m) => console.log(JSON.stringify(m));
let left, got = [];
const next = () => {
  if (left.length) return send({ id: 'r' + left.length, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: 't1', itemId: 'i', command: left.shift(), cwd: process.cwd() } });
  send({ method: 'item/completed', params: { threadId: 'other', item: { type: 'agentMessage', text: 'from a subagent' } } });
  send({ method: 'item/completed', params: { threadId: 't1', item: { type: 'agentMessage', text: got.join(' ') } } });
  send({ method: 'turn/completed', params: { threadId: 't1', turn: { status: 'completed', error: null } } });
};
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  appendFileSync(${JSON.stringify(log)}, line + '\\n');
  if (m.result) { got.push(m.result.decision); return next(); }
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  if (m.method?.startsWith('thread/')) send({ id: m.id, result: { thread: { id: 't1' } } });
  if (m.method === 'turn/start') {
    send({ id: m.id, result: {} });
    const text = m.params.input[0].text;
    if (text === 'die') { console.error('codex broke'); process.exit(3); }
    if (text === 'fail') return send({ method: 'turn/completed', params: { threadId: 't1', turn: { status: 'failed', error: { message: 'no quota' } } } });
    left = text.split('|'); next();
  }
});
`);
fakeProgram(home, 'codex', join(home, 'fake.mjs'));
process.env.PATH = `${home}${delimiter}${process.env.PATH}`;
const sent = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('answers reach Codex one at a time, "always" holds for the same command, and the conversation resumes', async () => {
  const s = { cwd: folder, model: 'm', effort: 'high' };
  const replies = ['always', 'no', 'once', 'no'];
  const seen = [];
  const activity = [];
  const approve = async (q) => { seen.push(q.text); return replies.shift(); };
  assert.equal(await codexAsking('npm test|npm test|node x|git push|git push', s, { approve, onProgress: (event) => activity.push(event) }), 'accept accept decline accept decline');
  assert.deepEqual(seen, ['npm test', 'node x', 'git push', 'git push']);
  assert.deepEqual(activity, Array.from({ length: 4 }, () => ['Waiting for your approval', 'Approval answered']).flat());
  assert.equal(s.id, 't1');
  const start = sent().find((m) => m.method === 'thread/start').params;
  assert.deepEqual([start.approvalPolicy, start.approvalsReviewer, start.sandbox, start.model], ['untrusted', 'user', 'workspace-write', 'm']);
  assert.equal(await codexAsking('npm test', s, { approve }), 'accept');
  assert.equal(sent().filter((m) => m.method === 'thread/resume')[0].params.threadId, 't1');
});

test('a window that fails is a refusal; a failed turn and a dead Codex are errors', async () => {
  assert.equal(await codexAsking('node x', { cwd: folder }, { approve: async () => { throw new Error('x'); } }), 'decline');
  await assert.rejects(codexAsking('fail', { cwd: folder }), /no quota/);
  await assert.rejects(codexAsking('die', { cwd: folder }), /codex broke/);
});

test('the time limit also closes the window', async () => {
  let closed = false;
  const approve = (q, { signal }) => new Promise((done) => signal.addEventListener('abort', () => { closed = true; done('no'); }));
  await assert.rejects(codexAsking('node x', { cwd: folder }, { approve, timeout: 3000 }), /timed out/);
  assert.ok(closed);
});
