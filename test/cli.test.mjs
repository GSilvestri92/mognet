// The command line, run as a child process. No model, vendor CLI or network is called: the vendors are fake scripts first in PATH.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const mognet = fileURLToPath(new URL('../mognet.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'mognet-cli-'));
after(() => rmSync(temp, { recursive: true, force: true }));
// Every state and settings file goes to a throwaway home, inherited by the children.
process.env.HOME = process.env.USERPROFILE = temp;
delete process.env.CODEX_HOME; // it would point to the real one
globalThis.fetch = async () => { throw new Error('no network in tests'); };

// Each fake answers as the real CLI does; FAKE_<NAME>=fail makes it fail, =exit makes it quit at once.
const FAKE = String.raw`
const [who, ...args] = process.argv.slice(2);
const mode = process.env['FAKE_' + who.toUpperCase()] ?? 'ok';
const expected = { claude: '-p /usage --no-session-persistence', agy: 'usage', codex: 'app-server' }[who];
if (args.join(' ') !== expected) { process.stderr.write('unexpected arguments: ' + args.join(' ') + '\n'); process.exit(9); }
if (mode === 'fail') { process.stderr.write(who + ' is not logged in\nsecond line\n'); process.exit(1); }
if (mode === 'exit') process.exit(3);
if (who === 'claude') {
  process.stdout.write('Current session: 72% used · resets Dec 24, 4:50am (Europe/Rome)\nCurrent week (all models): 21% used · resets Dec 25, 3am (Europe/Rome)\n');
} else if (who === 'agy') {
  process.stdout.write('Gemini\tWeekly Limit Remaining\t92%\nClaude and GPT models\tWeekly Limit Remaining\t40%\n');
} else {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: {} }) + '\n');
      if (m.id === 2) process.stdout.write(JSON.stringify({ id: 2, result: { rateLimits: {
        primary: { usedPercent: 25, windowDurationMins: 300 },
        secondary: { usedPercent: 60, windowDurationMins: 10080 },
      } } }) + '\n');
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

// The line of a vendor that cannot be read: no percentage, then the reason.
const unreadable = (who, why) => `${who.padEnd(7)} ${''.padEnd(10)} not readable: ${why}`;
const cli = (args, env = {}) => spawnSync(process.execPath, [mognet, ...args], {
  encoding: 'utf8',
  timeout: 60000,
  env: { ...process.env, ...env },
});

const { contextLength } = await import('../mognet.mjs');

// Had it run, the test runner's arguments would have been an unknown command and this file would have exited.
test('importing mognet.mjs runs no command and only gives the exports', () => {
  assert.equal(typeof contextLength, 'function');
  assert.equal(existsSync(join(temp, '.claude')), false);
});

test('context accepts 4096 and 262144 and rejects 4095 and 262145', () => {
  assert.equal(contextLength('4096'), 4096);
  assert.equal(contextLength('262144'), 262144);
  assert.throws(() => contextLength('4095'), /between 4096 and 262144/);
  assert.throws(() => contextLength('262145'), /between 4096 and 262144/);
});

test('context rejects anything that is not a plain number of tokens', () => {
  for (const value of [undefined, '', ' 8192', '8192.0', '1e4', '0x2000', '-8192', '65536 & calc']) {
    assert.throws(() => contextLength(value), /between 4096 and 262144/, String(value));
  }
});

test('context out of range exits 1 with the reason, before saving anything', () => {
  const r = cli(['context', '4095']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /between 4096 and 262144/);
  assert.equal(cli(['context']).status, 1);
});

test('names inherited from Object are not commands: usage and exit 2', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'nope']) {
    const r = cli([name]);
    assert.equal(r.status, 2, name);
    assert.match(r.stderr, /^usage: node mognet\.mjs/, name);
    assert.equal(r.stdout, '', name);
  }
});

test('quota shows every vendor\'s rows when all can be read', () => {
  const r = cli(['quota']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), [
    'claude   28% left  session  (resets Dec 24, 4:50am)',
    'claude   79% left  week (all models)  (resets Dec 25, 3am)',
    'codex    75% left  5 hours',
    'codex    40% left  7 days',
    'agy      92% left  Gemini, Weekly',
    'agy      40% left  Claude and GPT models, Weekly',
  ]);
});

test('quota with no command given is the default', () => {
  const r = cli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^claude {3}28% left/);
});

test('one failing vendor shows its own "not readable" line with the first line of its stderr, the others their rows', () => {
  const r = cli(['quota'], { FAKE_AGY: 'fail' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^claude {3}28% left/);
  assert.match(lines[2], /^codex {4}75% left/);
  assert.equal(lines[4], unreadable('agy', 'agy is not logged in'));
});

test('every vendor failing gives three "not readable" lines, codex with its exit code', () => {
  const r = cli(['quota'], { FAKE_CLAUDE: 'fail', FAKE_CODEX: 'exit', FAKE_AGY: 'fail' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), [
    unreadable('claude', 'claude is not logged in'),
    unreadable('codex', 'codex app-server closed before answering (exit 3)'),
    unreadable('agy', 'agy is not logged in'),
  ]);
});

test('on and off reach the Claude Code hook settings unless Codex is named, and status shows both', () => {
  assert.equal(cli(['status']).stdout.trim(), 'Claude Code: off\nCodex: off\nAntigravity: off');
  assert.equal(cli(['on']).status, 0);
  assert.equal(cli(['status']).stdout.trim(), 'Claude Code: on\nCodex: off\nAntigravity: off');
  assert.equal(cli(['on', 'codex']).status, 0);
  assert.equal(cli(['status', 'codex']).stdout.trim(), 'Codex: on');
  assert.equal(cli(['off']).status, 0);
  assert.equal(cli(['status']).stdout.trim(), 'Claude Code: off\nCodex: on\nAntigravity: off');
  assert.equal(cli(['on', 'gemini']).status, 1);
});
