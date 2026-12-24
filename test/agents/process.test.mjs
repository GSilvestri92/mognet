import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { descendants, killTree, processes } from '../../src/agents/process.mjs';

test('descendants finds the whole tree and nothing else', () => {
  const all = [[2, 1], [3, 2], [4, 3], [5, 2], [6, 1]].map(([pid, parent]) => ({ pid, parent }));
  assert.deepEqual(descendants(2, all).sort(), [3, 4, 5]);
  assert.deepEqual(descendants(6, all), []);
});

test('stopping an agent started through a shell stops what it started too', async () => {
  // The `exit` keeps a POSIX shell from being replaced by its only command.
  const command = `"${process.execPath}" -e "console.log(process.pid); setInterval(() => {}, 1000)"`;
  const child = spawn(process.platform === 'win32' ? command : `${command}; exit`, [], { shell: true });
  const pid = Number(await new Promise((done) => child.stdout.once('data', done)));
  killTree(child);
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail('still running');
});

test('processes lists this one with its parent', { skip: process.platform === 'win32' }, () => {
  assert.equal(processes().find((p) => p.pid === process.pid).parent, process.ppid);
});
