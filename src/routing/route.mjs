import { MODELS, RESERVE, WORKERS } from '../config.mjs';
import { wantsWrite } from '../permissions.mjs';
import { availability, quotaRows, summarize } from './availability.mjs';
import { classify } from './classify.mjs';

// The model for a destination and a difficulty, as { model, effort, level }. `group`: whose quota in agy.
export const sized = (to, level, group) => ({ ...MODELS[to === 'agy' && group === 'Claude' ? 'agyClaude' : to][level], level });

// Where else a request can go. `short`: only when the first choice is short of quota, because it does that work worse.
const fallbacks = {
  claude: [{ to: 'agy', group: 'Claude' }, { to: 'codex' }],
  codex: [{ to: 'claude' }, { to: 'agy', group: 'Claude' }],
  agy: [{ to: 'claude' }, { to: 'codex', short: true }, { to: 'agy', group: 'Claude', short: true }],
};

// Check workers in order. Both agy pools share a single CLI response.
async function findWorker(level, options) {
  const rowsByProvider = new Map();
  for (const { to, group } of WORKERS) {
    if (options.only && to !== options.only) continue;
    if (!rowsByProvider.has(to)) rowsByProvider.set(to, await quotaRows(to, options));
    if (summarize(rowsByProvider.get(to), group).left >= RESERVE) return { to, ...sized(to, level, group) };
  }
  return null;
}

export async function takeOver(level, options = {}) {
  const { left } = await availability('claude', '', options);
  return left !== null && left < RESERVE ? findWorker(level, options) : null;
}

function mayUseExpiring(prompt, picked, options) {
  const homePrompt = options.cached && picked.to === options.home;
  return picked.clear && !homePrompt && !options.write && !wantsWrite(prompt);
}

// Prefer an expiring week, then the configured fallback order. Below the
// reserve everywhere, use the largest remaining balance, including our own.
function fallback(original, left, alternatives) {
  let best = original;
  let spare = left;
  for (const next of alternatives.sort((a, b) => Boolean(b.soon) - Boolean(a.soon))) {
    if (next.left === null || next.left <= spare) continue;
    best = { to: next.to, ...sized(next.to, original.level, next.group) };
    spare = next.left;
    if (spare >= RESERVE) break;
  }
  if (spare === 0) throw new Error('no quota left on any installed agent: wait for a reset, or use --to local');
  return { ...best, reason: `${original.reason}; ${original.to} has ${left}% left` };
}

export async function route(prompt, options = {}) {
  const picked = await classify(prompt, options);
  const { to, level, reason } = picked;
  const original = { to, reason, ...sized(to, level) };
  if (to === 'local' || picked.stays) return original;

  const own = await availability(to, to === 'agy' ? 'Gemini' : '', options);
  if (own.left === null) return original;
  const short = own.left < RESERVE;
  if (short && options.work && to === 'claude') {
    const worker = await findWorker(level, options);
    // A read-only answer elsewhere cannot take over a writing task.
    return worker ? { ...worker, write: true, reason: `${reason}; claude has ${own.left}% left` } : original;
  }
  if (!short && (own.soon || !mayUseExpiring(prompt, picked, options))) return original;

  const candidates = fallbacks[to].filter((next) => short || !next.short);
  const alternatives = await Promise.all(candidates.map(async (next) => ({
    ...next, ...await availability(next.to, next.group, options),
  })));
  if (short) return fallback(original, own.left, alternatives);
  const next = alternatives.find((candidate) => candidate.soon && candidate.left >= RESERVE);
  if (!next) return original;
  return { to: next.to, ...sized(next.to, level, next.group),
    reason: `${reason}; ${next.to} resets in ${Math.ceil(next.soon.hours)}h with ${next.soon.left}% left` };
}
