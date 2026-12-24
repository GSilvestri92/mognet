// Picks the destination of a conversation's first prompt: fixed rules, then the local decision model, then quota:
// away from a destination that is short, towards one whose week is about to end unused.
import { join } from 'node:path';
import { EXPIRING, MODELS, OLLAMA, RESERVE, STATE_DIR, WORKERS, readJson, writeJson } from './config.mjs';
import { kbTools } from './kb.mjs';
import { assertLocal, modelFor } from './models.mjs';
import { wantsWrite } from './permissions.mjs';
import { quota } from './quota.mjs';

const SURE = 0.6; // below this confidence the prompt stays with Claude

const criteria = {
  claude: 'Changes files, runs commands or uses git in the current project, or continues the ongoing conversation',
  codex: 'Code review, bug hunt, root-cause analysis or a second implementation of code',
  gemini: 'Web research, latest news, comparing products or reading very long public material',
  local: 'Self-contained text task on the text given: summarize, translate, rewrite, classify, draft a short message, or private data',
};
const difficulty = {
  type: 'choice',
  instructions: 'How hard is this user request for an AI assistant?',
  criteria: {
    simple: 'Quick and mechanical: a short answer, a translation, a rename, a typo, a fact that is easy to look up',
    normal: 'Ordinary work: one bug, one feature, a review of some code, a comparison, an explanation',
    hard: 'Demanding: spans a whole system, needs deep reasoning, architecture, security, concurrency, an unknown root cause or extensive research',
  },
};
// In doubt a request is normal: neither the weakest model nor the costliest.
const levelOf = ({ choice, confidence }) => (confidence >= SURE ? choice : 'normal');
// Never sent away without a yes: written secrets, known token shapes, private keys, IBAN, tax code, or a request to keep it here.
// The word "password" alone is ordinary work, so it does not count. Patterns can miss some.
const PRIVATE = [
  /(?:password|passwd|pwd|api[ _-]?key|token|secret)["']?\s*(?:[:=]\s*["']?[^\s"']|(?:è|is)\s+(?=\S*\d)\S{6})/i, // "the token is expired" is not one
  /\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bIT\d{2} ?[A-Z] ?(?:\d ?){10}(?:[0-9A-Z] ?){11}[0-9A-Z]\b/i,
  /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/i,
  /\b(?:riservat[oaie]|confidenzial[ei]|confidential|non deve uscire)\b/i,
];
export const isPrivate = (text) => PRIVATE.some((pattern) => pattern.test(text));
// A request that names two other agents asks to coordinate them: that is the job of the agent the user is typing to.
const COORDINATE = /(?=.*\bcodex\b)(?=.*\b(?:gemini|agy)\b)/is;
// The same, typed to Codex or to Gemini.
const COORDINATE_HOME = { codex: /(?=.*\bclaude\b)(?=.*\b(?:gemini|agy)\b)/is, agy: /(?=.*\bclaude\b)(?=.*\bcodex\b)/is };
const SURE_LOCAL = 0.8; // the local model is weak and sees no files: ask more before trusting it with a task

async function decide(state, questions, timeout = 120000) {
  const model = modelFor('decision');
  assertLocal(model);
  const res = await fetch(`${OLLAMA}/v1/systemone`, {
    method: 'POST',
    body: JSON.stringify({ model, state, questions }),
    signal: AbortSignal.timeout(timeout),
  });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(body.error?.message ?? body.error ?? res.status);
  return body.answers;
}

// How hard a request is, when its destination is already known.
export async function classifyLevel(prompt, { timeout } = {}) {
  try {
    return levelOf((await decide(prompt, { level: difficulty }, timeout)).level);
  } catch {
    return 'normal';
  }
}

// The model for a destination and a difficulty, as { model, effort, level }. `group`: whose quota in agy.
export const sized = (to, level, group) => ({ ...MODELS[to === 'agy' && group === 'Claude' ? 'agyClaude' : to][level], level });

// `sure`: the confidence needed to leave Claude. `clear` in the result: the model decided, with that confidence.
// `home`: the agent the user is typing to, which keeps what the model is unsure about. The criterion `claude` describes
// work in the project, so for another home it means that one, and `stays` that quota must not move the prompt either.
export async function classify(prompt, { sure = SURE, timeout, home = 'claude' } = {}) {
  const keep = (level, reason) => ({ to: home, level, reason, ...(home !== 'claude' && { stays: true }) });
  if (isPrivate(prompt)) return { to: 'local', level: 'normal', reason: 'rule: private words' };
  if (COORDINATE.test(prompt) || COORDINATE_HOME[home]?.test(prompt)) return keep('normal', 'rule: coordinates other agents');
  try {
    const answers = await decide(prompt, {
      to: { type: 'choice', instructions: 'Which assistant should handle this user request?', criteria },
      level: difficulty,
    }, timeout);
    const choice = answers.to.choice === 'gemini' ? 'agy' : answers.to.choice;
    const confidence = answers.to.confidence;
    const level = levelOf(answers.level);
    if (choice === 'local' && !modelFor('local')) return keep(level, 'rule: no local model');
    // The local model cannot read the KB.
    if (choice === 'local' && kbTools().length && /\b(kb|cartographer)\b/i.test(prompt)) return keep(level, 'rule: needs the KB');
    if (choice !== 'claude' && confidence < (choice === 'local' ? Math.max(sure, SURE_LOCAL) : sure)) return keep(level, `unsure (${choice} ${confidence.toFixed(2)})`);
    if (choice === 'claude' && home !== 'claude') return keep(level, `${modelFor('decision')} ${confidence.toFixed(2)}`);
    return { to: choice, level, clear: true, reason: `${modelFor('decision')} ${confidence.toFixed(2)}` };
  } catch (e) {
    return keep('normal', `no decision: ${e.message}`);
  }
}

// Asked on follow-ups, only to suggest a clean start: the conversation is never switched by itself.
export async function isNewTask(previous, next) {
  try {
    const answers = await decide({ previous_request: previous, next_request: next }, {
      fresh: { type: 'noul', instructions: 'Is next_request a different task that does not need anything from previous_request?' },
    });
    return answers.fresh.noul >= 0.85;
  } catch {
    return false;
  }
}

const cacheFile = join(STATE_DIR, 'quota.json');

// The windows that apply, cached for five minutes. Empty = not readable.
// `cached`: whatever the cache holds, however old, without calling a CLI.
async function windows(who, group = '', { cached = false } = {}) {
  let entry = readJson(cacheFile, {})[who];
  if (cached && !entry) return [];
  if (!cached && (!entry || Date.now() - entry.at > 300000)) {
    try {
      entry = { at: Date.now(), rows: await quota[who]() };
    } catch {
      return [];
    }
    // Read again: another process may have saved another vendor meanwhile.
    writeJson(cacheFile, { ...readJson(cacheFile, {}), [who]: entry });
  }
  return entry.rows.filter((r) => r.window.startsWith(group));
}

// Lowest remaining percentage over the windows that apply. null = not readable.
export async function left(who, group, options) {
  const values = (await windows(who, group, options)).map((r) => r.left);
  return values.length ? Math.min(...values) : null;
}

// The weekly window about to reset with much of it unused, as { left, hours }, or null. With more than one
// weekly window all must be so: the tightest is the real limit.
export async function expiring(who, group, options) {
  const weekly = (await windows(who, group, options)).filter((r) => r.resetsAt)
    .map((r) => ({ left: r.left, hours: (r.resetsAt - Date.now()) / 3600000 }));
  if (!weekly.length || !weekly.every((w) => w.hours > 0 && w.hours <= EXPIRING.hours && w.left >= EXPIRING.left)) return null;
  return weekly.reduce((a, b) => (b.left < a.left ? b : a));
}

// Where else a request can go. `short`: only when the first choice is short of quota, because it does that work worse.
const fallbacks = {
  claude: [{ to: 'agy', group: 'Claude' }, { to: 'codex' }],
  codex: [{ to: 'claude' }, { to: 'agy', group: 'Claude' }],
  agy: [{ to: 'claude' }, { to: 'codex', short: true }],
};

// The first agent with quota for work that Claude is short of, as { to, model, effort, level }, or null.
export async function takeOver(level, options) {
  const claude = await left('claude', '', options);
  if (claude === null || claude >= RESERVE) return null;
  for (const { to, group } of WORKERS) {
    if (options?.only && to !== options.only) continue;
    if (await left(to, group, options) >= RESERVE) return { to, ...sized(to, level, group) };
  }
  return null;
}

// `options`: { sure, timeout, cached, home } are for the hook, which must decide quickly; `write` when the user allowed writing;
// `work` when another agent may take over, with writing, what Claude has no quota for; `only` names the one allowed to.
export async function route(prompt, options = {}) {
  const picked = await classify(prompt, options);
  const result = { to: picked.to, reason: picked.reason, ...sized(picked.to, picked.level) };
  if (picked.to === 'local' || picked.stays) return result;
  const own = await left(picked.to, picked.to === 'agy' ? 'Gemini' : '', options);
  if (own === null) return result;
  const short = own < RESERVE;
  if (short && options.work && picked.to === 'claude') {
    const worker = await takeOver(picked.level, options);
    // With nobody to do the work, a read-only answer elsewhere would not help.
    if (!worker) return result;
    return { ...worker, write: true, reason: `${picked.reason}; claude has ${own}% left` };
  }
  // Quota about to expire moves only what the model was sure about and what changes no files. The hook
  // answers read-only, so there a prompt meant for the home agent stays with it.
  if (!short && (!picked.clear || options.write || wantsWrite(prompt) || (options.cached && picked.to === (options.home ?? 'claude'))
    || await expiring(picked.to, picked.to === 'agy' ? 'Gemini' : '', options))) return result;
  const others = await Promise.all(fallbacks[picked.to].filter((next) => short || !next.short)
    .map(async (next) => ({ ...next, soon: await expiring(next.to, next.group, options) })));
  if (!short) {
    for (const next of others) {
      if (!next.soon || await left(next.to, next.group, options) < RESERVE) continue;
      return { to: next.to, ...sized(next.to, picked.level, next.group),
        reason: `${picked.reason}; ${next.to} resets in ${Math.ceil(next.soon.hours)}h with ${next.soon.left}% left` };
    }
    return result;
  }
  let best = { ...result, spare: own };
  for (const next of others.sort((a, b) => Boolean(b.soon) - Boolean(a.soon))) {
    const spare = await left(next.to, next.group, options);
    if (spare === null || spare <= best.spare) continue;
    best = { to: next.to, ...sized(next.to, picked.level, next.group), spare };
    if (spare >= RESERVE) break;
  }
  const { spare, ...choice } = best;
  if (spare === 0) throw new Error('no quota left on Claude, Codex or agy: wait for a reset, or use --to local');
  return { ...choice, reason: `${picked.reason}; ${picked.to} has ${own}% left` };
}
