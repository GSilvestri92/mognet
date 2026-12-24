import { join } from 'node:path';
import { EXPIRING, STATE_DIR, readJson, writeJson } from '../config.mjs';
import { installed } from '../agents/installed.mjs';
import { quota } from '../agents/quota.mjs';

const cacheFile = join(STATE_DIR, 'quota.json');
const MAX_AGE = 5 * 60_000;

// What was read from an agent that has since been removed does not count.
export function quotaCache() {
  return Object.fromEntries(Object.entries(readJson(cacheFile, {}) ?? {}).filter(([who]) => installed(who)));
}

// Hooks only use cached data, even when stale. An unreadable provider has no usable windows.
export async function quotaRows(who, { cached = false } = {}) {
  if (!installed(who)) return [];
  const entry = quotaCache()[who];
  if (cached || Date.now() - entry?.at <= MAX_AGE) {
    return Array.isArray(entry?.rows) ? entry.rows : [];
  }
  let rows;
  try {
    rows = await quota[who]();
  } catch {
    return [];
  }
  // Another process may have saved a different vendor during the read.
  writeJson(cacheFile, { ...quotaCache(), [who]: { at: Date.now(), rows } });
  return rows;
}

// All weekly windows must qualify. The tightest one sets the limit.
function expiring(rows, now) {
  const weekly = rows.filter((row) => row.resetsAt)
    .map((row) => ({ left: row.left, hours: (row.resetsAt - now) / 3_600_000 }));
  if (!weekly.length || !weekly.every((w) => w.hours > 0 && w.hours <= EXPIRING.hours && w.left >= EXPIRING.left)) return null;
  return weekly.reduce((a, b) => b.left < a.left ? b : a);
}

// Both answers come from the same read, including when a provider fails.
export function summarize(rows, group = '') {
  if (!Array.isArray(rows)) return { left: null, soon: null };
  const windows = rows.filter((row) => typeof row?.window === 'string' && row.window.startsWith(group) && Number.isFinite(row.left));
  const left = windows.length ? Math.min(...windows.map((row) => row.left)) : null;
  return { left, soon: expiring(windows, Date.now()) };
}

export async function availability(to, group, options) {
  return summarize(await quotaRows(to, options), group);
}
