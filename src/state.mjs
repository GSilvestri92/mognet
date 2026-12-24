import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR, folderKey, writeJson } from './config.mjs';

const file = join(STATE_DIR, 'session.json');
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validEntry(entry) {
  return record(entry) && record(entry.sessions)
    && (entry.auto === undefined || typeof entry.auto === 'boolean')
    && (entry.current === undefined || Object.hasOwn(entry.sessions, entry.current))
    && Object.values(entry.sessions).every((s) => record(s) && (s.write === undefined || typeof s.write === 'boolean'));
}

function folders(recover = false) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  let data;
  try { data = JSON.parse(raw); } catch { /* handled like a damaged entry below */ }
  // Old sessions have no reliable folder for consent.
  if (record(data) && !('folders' in data) && record(data.sessions)) return {};
  if (record(data?.folders) && Object.values(data.folders).every(validEntry)) return data.folders;
  if (!recover) throw new Error(`Damaged ${file}. Run node mognet.mjs new to start over.`);
  renameSync(file, `${file}.bad`);
  return {};
}

export function load(cwd) {
  return folders()[folderKey(cwd)] ?? { sessions: {} };
}

export function save(cwd, entry) {
  const all = folders();
  if (entry.auto || Object.keys(entry.sessions).length) all[folderKey(cwd)] = entry;
  else delete all[folderKey(cwd)];
  writeJson(file, { folders: all }, 1);
}

export function forget(cwd) {
  const all = folders(true);
  delete all[folderKey(cwd)];
  writeJson(file, { folders: all }, 1);
}
