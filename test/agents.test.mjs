import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const home = mkdtempSync(join(tmpdir(), 'mognet-agents-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
globalThis.fetch = async () => { throw new Error('no network in tests'); };

// Replace spawn before the agents import it, including on failure paths.
let child;
let killed;
childProcess.spawn = () => {
  child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), pid: 123,
    kill: () => { killed = true; },
  });
  return child;
};
childProcess.execFileSync = (...args) => { killed = args; };
syncBuiltinESMExports();
const { agents } = await import('../agents.mjs');
const { LOCAL_MODEL, OLLAMA } = await import('../config.mjs');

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
