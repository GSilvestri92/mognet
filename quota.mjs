// Remaining quota, read only through each vendor's official CLI. No model is called.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { bin } from './config.mjs';

const exec = promisify(execFile);

// A bare name on Windows is an npm .cmd shim, which only a shell can start: then the whole command is one fixed string.
function command(name, args) {
  const file = bin(name);
  if (file !== name || process.platform !== 'win32') return [file, args, false];
  return [[name, ...args].join(' '), [], true];
}

// Runs a vendor CLI with fixed arguments only: nothing typed by the user reaches it. Resolves to { stdout, stderr }.
export function run(name, args) {
  const [file, list, shell] = command(name, args);
  return exec(file, list, { encoding: 'utf8', timeout: 90000, windowsHide: true, shell });
}

const when = (d) => new Date(d).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
// `resetsAt` (milliseconds) is kept only for windows of a day or more: a 5-hour one always resets soon.
const row = (who, window, left, reset = '', resetsAt) => ({ who, window, left, reset, ...(resetsAt && { resetsAt }) });

// `Current session: 72% used · resets Dec 24, 4:50am (Europe/Rome)`; the reset and the time zone may be missing.
const CLAUDE_LINE = /^[ \t]*Current (.+?): (\d+(?:\.\d+)?)% used(?:[ \t]+\S+[ \t]+resets (.+?))?(?:[ \t]+\(([^()\n]*)\))?[ \t\r]*$/gm;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// `Dec 25, 3am` as a time; undefined when it is written otherwise or in another time zone than this computer's.
function claudeReset(text, zone, now) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(text ?? '');
  if (!m || !MONTHS.includes(m[1]) || (zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone)) return undefined;
  const hour = (Number(m[3]) % 12) + (m[5] === 'pm' ? 12 : 0);
  const at = new Date(now.getFullYear(), MONTHS.indexOf(m[1]), Number(m[2]), hour, Number(m[4] ?? 0));
  // The year is not written: a date months ago is in the next one.
  if (now - at > 180 * 86400000) at.setFullYear(at.getFullYear() + 1);
  return at.getTime();
}

export function parseClaude(text, now = new Date()) {
  const rows = [...String(text ?? '').matchAll(CLAUDE_LINE)]
    .map(([, window, used, reset, zone]) => row('claude', window, 100 - Number(used), reset, window.startsWith('week') ? claudeReset(reset, zone, now) : undefined));
  if (!rows.length || rows.some((r) => !Number.isFinite(r.left))) throw new Error('unexpected /usage output');
  return rows;
}

const span = (mins) => (mins >= 1440 ? `${mins / 1440} days` : `${mins / 60} hours`);

// The `rateLimits` of Codex's account/rateLimits/read answer.
export function parseCodex(limits) {
  const windows = [limits?.primary, limits?.secondary].filter(Boolean);
  if (!windows.length || windows.some((w) => !Number.isFinite(w.usedPercent) || !(w.windowDurationMins > 0))) {
    throw new Error('unexpected account/rateLimits/read answer');
  }
  return windows.map((w) => row('codex', span(w.windowDurationMins), 100 - w.usedPercent,
    Number.isFinite(w.resetsAt) ? when(w.resetsAt * 1000) : '',
    w.windowDurationMins >= 1440 && Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : undefined));
}

// Tab separated: group, "Weekly Limit Remaining", "92%", and an ISO date that may be missing.
export function parseAgy(text) {
  const rows = String(text ?? '').split(/\r?\n/).map((l) => l.trim().split('\t')).filter((c) => c.length >= 3)
    .map(([group, window, left, reset = '']) => {
      if (!/^\d+(?:\.\d+)?%$/.test(left.trim())) throw new Error('unexpected `agy usage` output');
      const date = reset.trim() ? new Date(reset.trim()) : null;
      if (date && Number.isNaN(date.getTime())) throw new Error('unexpected `agy usage` output');
      return row('agy', `${group.trim()}, ${window.trim().replace(/ Limit Remaining$/, '')}`, Number(left.trim().slice(0, -1)), date ? when(date) : '',
        /week/i.test(window) ? date?.getTime() : undefined);
    });
  if (!rows.length) throw new Error('unexpected `agy usage` output');
  return rows;
}

// Codex reports its limits only through its app server, spoken to in JSON lines on stdin and stdout.
function codexLimits() {
  return new Promise((resolve, reject) => {
    const [file, args, shell] = command('codex', ['app-server']);
    const child = spawn(file, args, { shell, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let settled = false;
    const timer = setTimeout(() => {
      done(reject, new Error('codex app-server did not answer in 30 s'));
      child.kill();
    }, 30000);
    function done(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      fn(value);
    }
    const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
    // It may exit before reading what was sent: the close event says why, a broken pipe adds nothing.
    child.stdin.on('error', () => {});
    child.on('error', (e) => done(reject, e));
    child.on('close', (code) => done(reject, new Error(`codex app-server closed before answering (exit ${code})`)));
    // Decoded as a stream, so a character split between two chunks is not broken.
    child.stdout.setEncoding('utf8');
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (settled) return;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
        if (m.id === 2) m.error ? done(reject, new Error(m.error.message)) : done(resolve, m.result?.rateLimits);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'mognet', version: '0.1.0' } } });
  });
}

// Each one is asynchronous, so the three CLIs are read at the same time.
export const quota = {
  // `/usage` in print mode is answered by the CLI itself, without a model call.
  claude: async () => parseClaude((await run('claude', ['-p', '/usage', '--no-session-persistence'])).stdout),
  codex: async () => parseCodex(await codexLimits()),
  agy: async () => parseAgy((await run('agy', ['usage'])).stdout),
};
