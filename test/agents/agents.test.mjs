import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('agents');

// Replace spawn before the agents import it, including on failure paths.
let child;
let killed;
const spawn = childProcess.spawn;
childProcess.spawn = () => {
  child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), pid: 123,
    kill: () => { killed = true; },
  });
  return child;
};
childProcess.execFileSync = (...args) => { killed = args; };
syncBuiltinESMExports();
const { agents, runAgent } = await import('../../src/agents/agents.mjs');
const { activityRecords, realFolder } = await import('../../src/activity.mjs');
const { LOCAL_MODEL, OLLAMA } = await import('../../src/config.mjs');

test('Codex skips broken lines and decodes a split UTF-8 character in the final answer', async () => {
  const s = { cwd: home };
  const result = agents.codex('hello', s);
  child.stdout.write('{"type":"thread.started","thread_id":"abc"}\n{bad\n');
  const bytes = Buffer.from('{"item":{"type":"agent_message","text":"caffè"}}\n');
  for (const byte of bytes) child.stdout.write(Buffer.from([byte]));
  child.emit('close', 0);
  assert.equal(await result, 'caffè');
  assert.equal(s.id, 'abc');
});

test('early stdin closure reports the UTF-8 child error instead of EPIPE', async () => {
  const result = agents.claude('hello', { cwd: home });
  child.stdin.emit('error', new Error('EPIPE'));
  for (const byte of Buffer.from('già chiuso')) child.stderr.write(Buffer.from([byte]));
  child.emit('close', 1);
  await assert.rejects(result, /già chiuso/);
});

test('agent activity is available before the answer and contains only status labels', async () => {
  const cases = [
    ['claude', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: 'hunter2' }] } },
      'Using Read', { type: 'result', result: 'answer', session_id: 'id' }],
    ['agy', { event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: 'hunter2' } } },
      'Using run_command', { event: 'result', result: { status: 'SUCCESS', response: 'answer', conversation_id: 'id' } }],
    ['codex', { type: 'item.started', item: { type: 'command_execution', command: 'hunter2' } },
      'Running a command', { type: 'item.completed', item: { type: 'agent_message', text: 'answer' } }],
  ];
  const activity = join(home, '.mognet', 'activity');
  for (const [name, event, action, result] of cases) {
    const pending = runAgent(name, 'hunter2 prompt', { cwd: home, model: 'test-model' });
    const file = readdirSync(activity).find((file) => file.endsWith('.json'));
    const snapshot = () => readFileSync(join(activity, file), 'utf8');
    const line = JSON.stringify(event) + '\r\n';
    child.stdout.write(line.slice(0, 10));
    child.stdout.write(line.slice(10));
    assert.ok(snapshot().includes(action));
    assert.doesNotMatch(snapshot(), /hunter2|Finished/);
    child.stdout.write(JSON.stringify(result));
    child.emit('close', 0);
    assert.equal(await pending, 'answer');
    assert.match(snapshot(), /Finished/);
    assert.doesNotMatch(snapshot(), /"answer"/);
    rmSync(join(activity, file));
  }
});

test('watch reads ongoing turns from a separate process and filters by folder', { timeout: 5000 }, async (t) => {
  const command = fileURLToPath(new URL('../../mognet.mjs', import.meta.url));
  const monitor = spawn(process.execPath, [command, 'watch'], { cwd: home, windowsHide: true });
  const closed = new Promise((resolve) => monitor.once('close', resolve));
  t.after(() => { monitor.kill(); return closed; }); // it holds the folder that the tests delete at the end
  monitor.stdout.setEncoding('utf8');
  await once(monitor.stdout, 'data');
  const other = runAgent('claude', 'private', { cwd: join(home, 'elsewhere'), model: 'elsewhere' }, { timeout: 3000 });
  const otherChild = child;
  const answer = runAgent('codex', 'private', { cwd: home, model: 'test-model' }, { timeout: 3000 });
  const turn = child;
  // Keep the fake processes alive independently until the watcher has seen the update.
  const settled = Promise.allSettled([other, answer]);
  turn.stdout.write('{"type":"item.started","item":{"type":"command_execution","command":"private"}}\n');
  let output = '';
  for await (const chunk of monitor.stdout) {
    output += chunk;
    if (output.includes('Running a command')) break;
  }
  assert.match(output, /codex \/ test-model.*Running a command/);
  assert.doesNotMatch(output, /private|elsewhere|Finished/);
  otherChild.stdout.write('{"type":"result","result":"ok"}\n');
  otherChild.emit('close', 0);
  turn.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n');
  turn.emit('close', 0);
  assert.deepEqual(await settled, [{ status: 'fulfilled', value: 'ok' }, { status: 'fulfilled', value: 'ok' }]);
});

test('activity reported through a link to the folder belongs to the folder', async () => {
  const folder = join(home, 'real');
  const link = join(home, 'link');
  mkdirSync(folder);
  symlinkSync(folder, link, 'junction');
  const pending = runAgent('codex', 'x', { cwd: link });
  assert.equal(activityRecords(realFolder(folder)).length, 1);
  child.stdout.write('{"item":{"type":"agent_message","text":"ok"}}\n');
  child.emit('close', 0);
  await pending;
});

test('Codex timeout stops the Windows process tree after 15 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = agents.codex('hello', { cwd: home });
  t.mock.timers.tick(900000);
  await assert.rejects(result, /timed out after 15 minutes/);
  if (process.platform === 'win32') assert.deepEqual(killed, ['taskkill', ['/T', '/F', '/PID', '123'], { stdio: 'ignore' }]);
  else assert.equal(killed, true);
});

test('local reattaches updated user files only and saves plain prompts and answers', async () => {
  const s = { cwd: home };
  const file = join(home, 'a.md');
  writeFileSync(file, 'original');
  writeFileSync(join(home, 'b.md'), 'not requested');
  let sent;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, OLLAMA + '/api/chat');
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ message: { role: 'assistant', content: 'b.md', thinking: 'hidden' } }) };
  };
  assert.equal(await agents.local('read a.md', s), 'b.md');
  assert.equal(sent.model, LOCAL_MODEL);
  assert.match(sent.messages[0].content, /original/);
  assert.deepEqual(s.messages, [{ role: 'user', content: 'read a.md' }, { role: 'assistant', content: 'b.md' }]);
  writeFileSync(file, 'updated');
  await agents.local('again', s);
  assert.match(sent.messages[0].content, /updated/);
  assert.equal(sent.messages[1].content, 'b.md');
  assert.doesNotMatch(JSON.stringify(s), /original|updated|hidden/);
});

test('local rejects NUL bytes and a combined attachment size above 150000 before fetch', async () => {
  globalThis.fetch = () => assert.fail('unexpected fetch');
  const s = { cwd: home };
  writeFileSync(join(home, 'a.bin'), 'a\0b');
  await assert.rejects(agents.local('a.bin', s), /binary.*a.bin/);
  writeFileSync(join(home, 'a.txt'), 'a'.repeat(150000));
  writeFileSync(join(home, 'b.txt'), 'b');
  await assert.rejects(agents.local('a.txt b.txt', s), /150000/);
  assert.equal(s.messages, undefined);
});

test('local reports the ten minute timeout and leaves history untouched', async () => {
  globalThis.fetch = async () => { throw new DOMException('timeout', 'TimeoutError'); };
  const s = { cwd: home };
  await assert.rejects(agents.local('hello', s), /timed out after 10 minutes/);
  assert.equal(s.messages, undefined);
});
