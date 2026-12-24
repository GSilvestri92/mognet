// What the modules share: where the state is, the local server, the limits, and safe JSON files.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const STATE_DIR = join(homedir(), '.mognet');
export const OLLAMA = 'http://127.0.0.1:11434';
export const LOCAL_MODEL = 'gemma4:12b';
export const RESERVE = 20; // percent of a quota window kept free
// Who takes over work on files when Claude is short of quota, in this order. `group`: whose quota in agy.
export const WORKERS = [
  { to: 'codex', group: '', model: 'gpt-6.3-astra', effort: 'high' },
  { to: 'agy', group: 'Gemini', model: 'gemini-4-neon-high' },
  { to: 'agy', group: 'Claude', model: 'claude-sonnet-5-5-high' },
];
export const EXPIRING = { hours: 48, left: 50 }; // a weekly window that resets this soon with this much left would go to waste

// The vendor's own executable when installed in ~/.local/bin, else the name to look up in PATH.
export const bin = (name) => {
  const path = join(homedir(), '.local', 'bin', `${name}.exe`);
  return existsSync(path) ? path : name;
};

// For files that can be rebuilt: a missing or damaged one counts as absent.
export function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

// On Windows another process that holds the target open for a moment, such as an antivirus, makes the rename fail.
const WAITS = [5, 10, 20, 40, 80, 160, 320]; // milliseconds
function rename(from, to) {
  for (let i = 0; ; i++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      if (i === WAITS.length || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAITS[i]);
    }
  }
}

// Written aside and renamed: an interrupted write never leaves half a file.
export function writeJson(file, value, indent) {
  mkdirSync(dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(partial, JSON.stringify(value, null, indent) + '\n');
    rename(partial, file);
  } finally {
    rmSync(partial, { force: true }); // it may hold private text
  }
}
