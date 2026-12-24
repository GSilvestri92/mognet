// What the modules share: where the state is, the local server, the limits, and safe JSON files.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const STATE_DIR = join(homedir(), '.mognet');
const settingsFile = join(STATE_DIR, 'config.json');
export const settings = () => readJson(settingsFile, {}) ?? {};
export const updateSettings = (changes) => writeJson(settingsFile, { ...settings(), ...changes });
export const folderKey = (cwd) => process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd);

export const OLLAMA = 'http://127.0.0.1:11434';
// Used until the user chooses others with `mognet model`.
export const LOCAL_MODEL = 'gemma4:12b';
export const DECISION_MODEL = 'nimble';
export const RESERVE = 20; // percent of a quota window kept free
// The model for each difficulty, so that the strongest and costliest only get what needs them. `agyClaude`: Claude in agy.
export const MODELS = {
  claude: { simple: { model: 'haiku' }, normal: { model: 'sonnet' }, hard: { model: 'opus' } },
  codex: {
    simple: { model: 'gpt-6-luna', effort: 'medium' },
    normal: { model: 'gpt-6.2-sol', effort: 'medium' },
    hard: { model: 'gpt-6.3-astra', effort: 'high' },
  },
  agy: { simple: { model: 'gemini-4-hydrogen-low' }, normal: { model: 'gemini-4-neon-medium' }, hard: { model: 'gemini-4-carbon-high' } },
  agyClaude: { simple: { model: 'claude-sonnet-5-5-low' }, normal: { model: 'claude-sonnet-5-5-medium' }, hard: { model: 'claude-opus-5-5-medium' } },
  local: { simple: {}, normal: {}, hard: {} },
};
export const LEVELS = ['simple', 'normal', 'hard'];
// Who takes over work on files when Claude is short of quota, in this order. `group`: whose quota in agy.
export const WORKERS = [{ to: 'codex', group: '' }, { to: 'agy', group: 'Gemini' }, { to: 'agy', group: 'Claude' }];
export const EXPIRING = { hours: 48, left: 50 }; // a weekly window that resets this soon with this much left would go to waste

// The vendor's own executable when installed in ~/.local/bin, else the name to look up in PATH.
export const bin = (name) => {
  const path = join(homedir(), '.local', 'bin', process.platform === 'win32' ? `${name}.exe` : name);
  return existsSync(path) ? path : name;
};

// The name to type in a terminal: PowerShell may refuse the scripts that npm installs next to the .cmd ones.
export const typed = (name) => (process.platform === 'win32' ? `${name}.cmd` : name);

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
