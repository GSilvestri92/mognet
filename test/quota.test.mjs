// No model, vendor CLI or network is called: the vendors are small fake scripts put first in PATH.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { after, afterEach } from 'node:test';

const temp = mkdtempSync(join(tmpdir(), 'mognet-quota-'));
after(() => rmSync(temp, { recursive: true, force: true }));
// Every state file goes to a throwaway home, and ~/.local/bin there is empty: bin() returns the bare names.
process.env.HOME = process.env.USERPROFILE = temp;
process.env.TZ = 'Europe/Rome';
globalThis.fetch = async () => { throw new Error('no network in tests'); };

// Each fake checks its arguments and answers as the real CLI does; FAKE_<NAME> changes how.
const FAKE = String.raw`
const [who, ...args] = process.argv.slice(2);
const mode = process.env['FAKE_' + who.toUpperCase()] ?? 'ok';
const expected = { claude: '-p /usage --no-session-persistence', agy: 'usage', codex: 'app-server' }[who];
if (args.join(' ') !== expected) { process.stderr.write('unexpected arguments: ' + args.join(' ') + '\n'); process.exit(9); }
if (mode === 'fail') { process.stderr.write(who + ' is not logged in\nsecond line\n'); process.exit(1); }
if (mode === 'exit') process.exit(3);
if (who === 'claude') {
  process.stdout.write('Usage\n\nCurrent session: 72% used · resets Dec 24, 4:50am (Europe/Rome)\r\nCurrent week (all models): 21% used · resets Dec 25, 3am (Europe/Rome)\n');
} else if (who === 'agy') {
  process.stdout.write('Gemini\tWeekly Limit Remaining\t92%\t2026-12-30T08:00:00Z\nClaude and GPT models\tWeekly Limit Remaining\t40%\n');
} else {
  const reply = (m) => {
    const bytes = Buffer.from(JSON.stringify(m) + '\n');
    // Cut inside the first two-byte character, to check that the reader decodes a stream.
    const cut = bytes.indexOf(0xc3) + 1;
    if (cut < 1) return process.stdout.write(bytes);
    process.stdout.write(bytes.subarray(0, cut));
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 50);
  };
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.id === 1) { process.stdout.write('a log line, not JSON\n'); reply({ id: 1, result: {} }); }
      if (m.id === 2 && mode === 'error') reply({ id: 2, error: { message: 'accès refusé — connectez-vous' } });
      else if (m.id === 2) reply({ id: 2, result: { rateLimits: {
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798675200 },
        secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: 1799107200 },
      } } });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
`;
const fakes = join(temp, 'fakes');
mkdirSync(fakes);
writeFileSync(join(fakes, 'fake.mjs'), FAKE);
for (const who of ['claude', 'codex', 'agy']) {
  if (process.platform === 'win32') {
    writeFileSync(join(fakes, `${who}.cmd`), `@"${process.execPath}" "${join(fakes, 'fake.mjs')}" ${who} %*\r\n`);
  } else {
    writeFileSync(join(fakes, who), `#!/bin/sh\nexec "${process.execPath}" "${join(fakes, 'fake.mjs')}" ${who} "$@"\n`);
    chmodSync(join(fakes, who), 0o755);
  }
}
process.env.PATH = `${fakes}${delimiter}${process.env.PATH}`;
afterEach(() => { for (const who of ['CLAUDE', 'CODEX', 'AGY']) delete process.env[`FAKE_${who}`]; });

const { parseAgy, parseClaude, parseCodex, quota, run } = await import('../quota.mjs');
const when = (d) => new Date(d).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });

test('parseClaude reads session and week, with the reset and without the time zone', () => {
  const text = 'Usage\r\n\r\nCurrent session: 72% used · resets Dec 24, 4:50am (Europe/Rome)\r\nCurrent week (all models): 21% used · resets Dec 25, 3am (Europe/Rome)\r\n';
  assert.deepEqual(parseClaude(text, new Date('2026-12-24T03:00:00Z')), [
    { who: 'claude', window: 'session', left: 28, reset: 'Dec 24, 4:50am' },
    { who: 'claude', window: 'week (all models)', left: 79, reset: 'Dec 25, 3am', resetsAt: Date.parse('2026-12-25T02:00:00Z') },
  ]);
});

test('parseClaude finds the year of a weekly reset, and leaves out a date it cannot place', () => {
  const at = (reset, now) => parseClaude(`Current week (all models): 1% used · resets ${reset}`, new Date(now))[0].resetsAt;
  assert.equal(at('Jan 2, 12:30am (Europe/Rome)', '2026-12-30T12:00:00Z'), Date.parse('2027-01-01T23:30:00Z'));
  assert.equal(at('Dec 25, 12pm', '2026-12-24T12:00:00Z'), Date.parse('2026-12-25T11:00:00Z'));
  assert.equal(at('Dec 25, 3am (America/New_York)', '2026-12-24T12:00:00Z'), undefined);
  assert.equal(at('tomorrow', '2026-12-24T12:00:00Z'), undefined);
});

test('parseClaude accepts a window with no reset and a reset with no time zone', () => {
  assert.deepEqual(parseClaude('Current week (Sonnet only): 0% used\nCurrent session: 100% used · resets 5pm'), [
    { who: 'claude', window: 'week (Sonnet only)', left: 100, reset: '' },
    { who: 'claude', window: 'session', left: 0, reset: '5pm' },
  ]);
});

test('parseClaude throws on empty, unrelated or non-numeric output', () => {
  for (const text of ['', undefined, 'Error: not logged in', 'Current session: ??% used · resets Dec 24, 4:50am']) {
    assert.throws(() => parseClaude(text), /unexpected \/usage output/, String(text));
  }
});

test('parseCodex turns minutes into hours or days, left into 100 minus used, and seconds into a date', () => {
  assert.deepEqual(parseCodex({
    primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798675200 },
    secondary: { usedPercent: 60.5, windowDurationMins: 10080, resetsAt: 1799107200 },
  }), [
    { who: 'codex', window: '5 hours', left: 75, reset: when(1798675200 * 1000) },
    { who: 'codex', window: '7 days', left: 39.5, reset: when(1799107200 * 1000), resetsAt: 1799107200000 },
  ]);
});

test('parseCodex accepts a missing secondary window and a missing reset', () => {
  assert.deepEqual(parseCodex({ primary: { usedPercent: 0, windowDurationMins: 1440 }, secondary: null }),
    [{ who: 'codex', window: '1 days', left: 100, reset: '' }]);
});

test('parseCodex throws without windows, without a numeric percentage or without a duration', () => {
  for (const limits of [undefined, null, {}, { primary: null },
    { primary: { usedPercent: '25', windowDurationMins: 300 } },
    { primary: { usedPercent: NaN, windowDurationMins: 300 } },
    { primary: { usedPercent: 25 } }]) {
    assert.throws(() => parseCodex(limits), /unexpected account\/rateLimits\/read answer/, JSON.stringify(limits));
  }
});

test('parseAgy reads tab separated groups, with and without a reset date', () => {
  const text = 'Gemini\tWeekly Limit Remaining\t92%\t2026-12-30T08:00:00Z\r\nClaude and GPT models\tWeekly Limit Remaining\t40%\t\r\n\r\n';
  assert.deepEqual(parseAgy(text), [
    { who: 'agy', window: 'Gemini, Weekly', left: 92, reset: when('2026-12-30T08:00:00Z'), resetsAt: Date.parse('2026-12-30T08:00:00Z') },
    { who: 'agy', window: 'Claude and GPT models, Weekly', left: 40, reset: '' },
  ]);
});

test('parseAgy throws on empty output, a non-numeric percentage or a bad date', () => {
  for (const text of ['', 'not logged in', 'Gemini\tWeekly Limit Remaining\tN/A%', 'Gemini\tWeekly Limit Remaining\t92',
    'Gemini\tWeekly Limit Remaining\t92%\tsoon']) {
    assert.throws(() => parseAgy(text), /unexpected `agy usage` output/, text);
  }
});

test('quota.claude runs `claude -p /usage --no-session-persistence` and parses its output', async () => {
  assert.deepEqual((await quota.claude()).map((r) => [r.window, r.left]), [['session', 28], ['week (all models)', 79]]);
});

test('quota.agy runs `agy usage` and parses its output', async () => {
  assert.deepEqual((await quota.agy()).map((r) => [r.window, r.left]), [['Gemini, Weekly', 92], ['Claude and GPT models, Weekly', 40]]);
});

test('a failing CLI rejects with its stderr available to say why', async () => {
  process.env.FAKE_CLAUDE = 'fail';
  await assert.rejects(quota.claude(), (e) => /claude is not logged in/.test(e.stderr));
  process.env.FAKE_AGY = 'fail';
  await assert.rejects(quota.agy(), (e) => /agy is not logged in/.test(e.stderr));
});

test('run resolves to stdout and stderr of a vendor CLI', async () => {
  const { stdout, stderr } = await run('agy', ['usage']);
  assert.match(stdout, /^Gemini\t/);
  assert.equal(stderr, '');
});

test('quota.codex asks the app server, skipping lines that are not JSON', async () => {
  assert.deepEqual(await quota.codex(), [
    { who: 'codex', window: '5 hours', left: 75, reset: when(1798675200 * 1000) },
    { who: 'codex', window: '7 days', left: 40, reset: when(1799107200 * 1000), resetsAt: 1799107200000 },
  ]);
});

test('quota.codex rejects with the server error, decoded as UTF-8 across chunks', async () => {
  process.env.FAKE_CODEX = 'error';
  await assert.rejects(quota.codex(), { message: 'accès refusé — connectez-vous' });
});

test('quota.codex fails at once with the exit code when the server closes before answering', async () => {
  process.env.FAKE_CODEX = 'exit';
  const start = Date.now();
  await assert.rejects(quota.codex(), { message: 'codex app-server closed before answering (exit 3)' });
  assert.ok(Date.now() - start < 20000, 'not after the 30 s timeout');
});

test('the three vendors are read together, and one failure leaves the others readable', async () => {
  process.env.FAKE_CODEX = 'exit';
  const results = await Promise.allSettled([quota.claude(), quota.codex(), quota.agy()]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
});
