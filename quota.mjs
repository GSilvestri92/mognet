// Remaining quota, read only through each vendor's official CLI.
import { execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const claudeExe = join(homedir(), '.local', 'bin', 'claude.exe');
export const claude = existsSync(claudeExe) ? `"${claudeExe}"` : 'claude';

// Commands are fixed strings: nothing typed by the user reaches a shell.
export const run = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 }).trim();
const when = (d) => new Date(d).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
const row = (who, window, left, reset = '') => ({ who, window, left, reset });

export const quota = {
  // `/usage` in print mode is answered by the CLI itself, without a model call.
  async claude() {
    const text = run(`${claude} -p /usage --no-session-persistence`);
    const rows = [...text.matchAll(/^Current (.+?): (\d+)% used(?: · resets (.+?))?(?: \(.*)?$/gm)]
      .map(([, window, used, reset]) => row('claude', window, 100 - used, reset));
    if (!rows.length) throw new Error('unexpected /usage output');
    return rows;
  },

  async codex() {
    const limits = await new Promise((resolve, reject) => {
      const child = spawn('codex app-server', { shell: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
      const done = (fn, value) => { clearTimeout(timer); child.stdin.end(); fn(value); };
      const timer = setTimeout(() => done(reject, new Error('codex app-server did not answer')), 30000);
      let buffer = '';
      child.on('error', (e) => done(reject, e));
      child.stdout.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
          if (m.id === 2) m.error ? done(reject, new Error(m.error.message)) : done(resolve, m.result.rateLimits);
        }
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'mognet', version: '0.1.0' } } });
    });
    return [limits.primary, limits.secondary].filter(Boolean).map((w) =>
      row('codex', w.windowDurationMins >= 1440 ? `${w.windowDurationMins / 1440} days` : `${w.windowDurationMins / 60} hours`,
        100 - w.usedPercent, when(w.resetsAt * 1000)));
  },

  async agy() {
    const rows = run('agy.cmd usage').split('\n').map((l) => l.trim().split('\t')).filter((c) => c.length >= 3)
      .map(([group, window, left, reset]) => row('agy', `${group}, ${window.replace(' Limit Remaining', '')}`, parseInt(left, 10), reset ? when(reset) : ''));
    if (!rows.length) throw new Error('unexpected `agy usage` output');
    return rows;
  },
};
