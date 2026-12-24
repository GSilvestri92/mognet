import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { temporaryHome } from '../../fixtures/home.mjs';

const home = temporaryHome('watch');
const { folderKey, STATE_DIR } = await import('../../src/config.mjs');
const { activityRecords, withActivity } = await import('../../src/activity.mjs');
const { watch } = await import('../../src/cli/watch.mjs');

test('watch rejects arguments before starting its polling loop', async () => {
  await assert.rejects(watch(['extra']), /usage: mognet watch/);
});

test('a failed turn ends with a status label and excludes error details', async () => {
  const cwd = join(home, 'failure');
  await assert.rejects(withActivity('local', { cwd }, {}, async ({ onProgress }) => {
    onProgress('Responding');
    onProgress('Responding');
    throw new Error('confidential response');
  }), /confidential/);
  const [[, record]] = activityRecords(folderKey(cwd));
  assert.equal(record.finished, true);
  assert.deepEqual(record.events.map((event) => event.action), ['Waiting for the model', 'Responding', 'Stopped before answering']);
  assert.doesNotMatch(JSON.stringify(record), /confidential/);
});

test('the monitor skips broken records and removes only expired activity files', () => {
  const cwd = folderKey(home);
  const dir = join(STATE_DIR, 'activity');
  mkdirSync(dir, { recursive: true });
  const stale = join(dir, randomUUID() + '.json');
  const unrelated = join(dir, 'other.json');
  for (const file of [stale, unrelated]) {
    writeFileSync(file, '{}');
    utimesSync(file, 1, 1);
  }
  writeFileSync(join(dir, randomUUID() + '.json'), JSON.stringify({ cwd, events: [null] }));
  assert.deepEqual(activityRecords(cwd), []);
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(unrelated), true);
});
