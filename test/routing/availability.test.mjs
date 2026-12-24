import assert from 'node:assert/strict';
import test from 'node:test';
import { temporaryHome } from '../../fixtures/home.mjs';
import { quotas } from '../../fixtures/quotas.mjs';

temporaryHome('availability');
const { availability, summarize } = await import('../../src/routing/availability.mjs');
const { quota } = await import('../../src/agents/quota.mjs');
const read = [];
for (const who of Object.keys(quota)) quota[who] = async () => { read.push(who); throw new Error('unavailable'); };

test('availability reads again after five minutes, never when only the cache is wanted, and ignores other groups', async () => {
  quotas({ claude: 40 }, { at: Date.now() - 300001 });
  assert.equal((await availability('claude', '', { cached: true })).left, 40);
  assert.deepEqual(read, []);
  assert.equal((await availability('claude')).left, null);
  assert.deepEqual(read, ['claude']);
  quotas({ gemini: 40, google: 10 });
  assert.equal((await availability('agy', 'Gemini')).left, 40);
  assert.equal((await availability('agy', 'Nothing')).left, null);
});

test('the lowest balance includes short windows and every weekly window must expire soon', () => {
  const resetsAt = Date.now() + 3_600_000;
  const rows = [
    { window: 'week', left: 80, resetsAt },
    { window: 'week (model)', left: 65, resetsAt },
    { window: 'session', left: 30 },
  ];
  const { left, soon } = summarize(rows);
  assert.equal(left, 30);
  assert.equal(soon.left, 65);
  rows[0].left = 49;
  assert.equal(summarize(rows).soon, null);
});

test('missing or malformed cached windows never cause a CLI call in the hook', async () => {
  const before = read.length;
  assert.deepEqual(await availability('missing', '', { cached: true }), { left: null, soon: null });
  assert.deepEqual(summarize([null, {}, { window: 2, left: 90 }]), { left: null, soon: null });
  assert.equal(read.length, before);
});
