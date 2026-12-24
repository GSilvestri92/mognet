import assert from 'node:assert/strict';
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, afterEach, beforeEach } from 'node:test';
import { writeJson } from '../src/config.mjs';

const folder = mkdtempSync(join(tmpdir(), 'mognet-config-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const file = join(folder, 'state.json');
const saved = () => JSON.parse(readFileSync(file, 'utf8'));

// The next `times` renames fail with `code`, as when another process holds the file open.
const { renameSync } = fs;
let calls;
function failing(times, code) {
  calls = 0;
  fs.renameSync = (...args) => {
    if (++calls <= times) throw Object.assign(new Error(`${code}: rename`), { code });
    return renameSync(...args);
  };
  syncBuiltinESMExports();
}
const restore = () => { fs.renameSync = renameSync; syncBuiltinESMExports(); };
afterEach(restore);
beforeEach(() => writeJson(file, { n: 1 }));

test('a rename refused for a moment is tried again', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    failing(3, code);
    writeJson(file, { code });
    assert.equal(calls, 4);
    assert.deepEqual(saved(), { code });
  }
});

test('a rename that is always refused ends with its own error, the old file and no leftovers', () => {
  failing(Infinity, 'EPERM');
  assert.throws(() => writeJson(file, { n: 2 }), { code: 'EPERM', message: 'EPERM: rename' });
  assert.equal(calls, 8);
  assert.deepEqual(saved(), { n: 1 });
  assert.deepEqual(readdirSync(folder), ['state.json']);
});

test('another error is not tried again', () => {
  failing(Infinity, 'ENOSPC');
  assert.throws(() => writeJson(file, { n: 2 }), { code: 'ENOSPC' });
  assert.equal(calls, 1);
});
