// Picks the destination of a conversation's first prompt: fixed rules, then the local decision model, then quota.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { quota } from './quota.mjs';

const MODEL = 'nimble';
const SURE = 0.6; // below this confidence the prompt stays with Claude
const RESERVE = 20; // percent of a quota window kept free

const criteria = {
  claude: 'Changes files, runs commands or uses git in the current project, or continues the ongoing conversation',
  codex: 'Code review, bug hunt, root-cause analysis or a second implementation of code',
  gemini: 'Web research, latest news, comparing products or reading very long public material',
  local: 'Self-contained text task on the text given: summarize, translate, rewrite, classify, draft a short message, or private data',
};
// These never leave the machine, whatever the model thinks: a written secret, an IBAN, a tax code, or a request to keep it here.
// The word "password" alone is ordinary work, so it does not count.
const PRIVATE = /\b(?:password|passwd|pwd|api[ _-]?key|token|secret)\s*[:=]\s*\S+|\bIT\d{2}[A-Z]\d{10}[0-9A-Z]{12}\b|\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b|\b(?:riservat[oaie]|confidenzial[ei]|confidential|non deve uscire)\b/i;
// A request that names two other agents asks to coordinate them: that is Claude's job.
const COORDINATE = /(?=.*\bcodex\b)(?=.*\b(?:gemini|agy)\b)/is;
const SURE_LOCAL = 0.8; // the local model is weak and sees no files: ask more before trusting it with a task

async function decide(state, questions) {
  const res = await fetch('http://127.0.0.1:11434/v1/systemone', {
    method: 'POST',
    body: JSON.stringify({ model: MODEL, state, questions }),
    signal: AbortSignal.timeout(120000),
  });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(body.error?.message ?? body.error ?? res.status);
  return body.answers;
}

export async function classify(prompt) {
  if (PRIVATE.test(prompt)) return { to: 'local', simple: false, reason: 'rule: private words' };
  if (COORDINATE.test(prompt)) return { to: 'claude', simple: false, reason: 'rule: coordinates other agents' };
  try {
    const answers = await decide(prompt, {
      to: { type: 'choice', instructions: 'Which assistant should handle this user request?', criteria },
      simple: { type: 'noul', instructions: 'Is this a quick, simple request that a small fast model can answer well?' },
    });
    const choice = answers.to.choice === 'gemini' ? 'agy' : answers.to.choice;
    const confidence = answers.to.confidence;
    const simple = answers.simple.noul >= 0.7;
    // The local model cannot read the KB.
    if (choice === 'local' && /\b(kb|cartographer)\b/i.test(prompt)) return { to: 'claude', simple, reason: 'rule: needs the KB' };
    if (choice !== 'claude' && confidence < (choice === 'local' ? SURE_LOCAL : SURE)) return { to: 'claude', simple, reason: `unsure (${choice} ${confidence.toFixed(2)})` };
    return { to: choice, simple, reason: `${MODEL} ${confidence.toFixed(2)}` };
  } catch (e) {
    return { to: 'claude', simple: false, reason: `no decision: ${e.message}` };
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

const cacheFile = join(homedir(), '.mognet', 'quota.json');

// Lowest remaining percentage over the windows that apply, cached for five minutes. null = not readable.
export async function left(who, group = '') {
  const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
  let entry = cache[who];
  if (!entry || Date.now() - entry.at > 300000) {
    try {
      entry = { at: Date.now(), rows: await quota[who]() };
    } catch {
      return null;
    }
    mkdirSync(join(homedir(), '.mognet'), { recursive: true });
    writeFileSync(cacheFile, JSON.stringify({ ...cache, [who]: entry }));
  }
  const values = entry.rows.filter((r) => r.window.startsWith(group)).map((r) => r.left);
  return values.length ? Math.min(...values) : null;
}

// Where to go when the first choice is short of quota.
const fallbacks = {
  claude: [{ to: 'agy', model: 'claude-sonnet-5-5-medium', group: 'Claude' }, { to: 'codex' }],
  codex: [{ to: 'claude' }, { to: 'agy', model: 'claude-sonnet-5-5-medium', group: 'Claude' }],
  agy: [{ to: 'claude' }, { to: 'codex' }],
};

// The model and effort that match how hard the request looks.
const sized = (to, simple) => (!simple ? {} : to === 'claude' ? { model: 'haiku' } : to === 'local' ? {} : { effort: 'low' });

export async function route(prompt) {
  const picked = await classify(prompt);
  const result = { to: picked.to, reason: picked.reason, ...sized(picked.to, picked.simple) };
  if (picked.to === 'local') return result;
  const own = await left(picked.to, picked.to === 'agy' ? 'Gemini' : '');
  if (own === null || own >= RESERVE) return result;
  for (const next of fallbacks[picked.to]) {
    const spare = await left(next.to, next.group ?? '');
    if (spare !== null && spare >= RESERVE) {
      const size = next.model ? { model: next.model } : sized(next.to, picked.simple);
      return { to: next.to, ...size, reason: `${picked.reason}; ${picked.to} has ${own}% left` };
    }
  }
  return { ...result, reason: `${picked.reason}; ${own}% left and no other has ${RESERVE}%` };
}
