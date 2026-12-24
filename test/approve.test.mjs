// Which requests of Codex reach the user, and the app-server conversation with a fake Codex. No window is opened.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { after } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'mognet-approve-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
const folder = join(home, 'project');
mkdirSync(join(folder, '.git'), { recursive: true });
mkdirSync(join(home, 'elsewhere'));
symlinkSync(join(home, 'elsewhere'), join(folder, 'link'), 'junction');

const { inside, onlyReads, question, visible } = await import('../approve.mjs');
const { codexAsking } = await import('../codex.mjs');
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
writeFileSync(join(home, 'codex.cmd'), `@"${process.execPath}" "%~dp0fake.mjs" %*\r\n`);
process.env.PATH = `${home}${delimiter}${process.env.PATH}`;
const sent = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('answers reach Codex one at a time, "always" holds for the same command, and the conversation resumes', windows, async () => {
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

test('a window that fails is a refusal; a failed turn and a dead Codex are errors', windows, async () => {
  assert.equal(await codexAsking('node x', { cwd: folder }, { approve: async () => { throw new Error('x'); } }), 'decline');
  await assert.rejects(codexAsking('fail', { cwd: folder }), /no quota/);
  await assert.rejects(codexAsking('die', { cwd: folder }), /codex broke/);
});

test('the time limit also closes the window', windows, async () => {
  let closed = false;
  const approve = (q, { signal }) => new Promise((done) => signal.addEventListener('abort', () => { closed = true; done('no'); }));
  await assert.rejects(codexAsking('node x', { cwd: folder }, { approve, timeout: 3000 }), /timed out/);
  assert.ok(closed);
});
