import assert from 'node:assert/strict';
import test from 'node:test';
import { descendants, processes } from '../../src/agents/process.mjs';

test('descendants finds the whole tree and nothing else', () => {
  const all = [[2, 1], [3, 2], [4, 3], [5, 2], [6, 1]].map(([pid, parent]) => ({ pid, parent }));
  assert.deepEqual(descendants(2, all).sort(), [3, 4, 5]);
  assert.deepEqual(descendants(6, all), []);
});

test('processes lists this one with its parent', { skip: process.platform === 'win32' }, () => {
  assert.equal(processes().find((p) => p.pid === process.pid).parent, process.ppid);
});
