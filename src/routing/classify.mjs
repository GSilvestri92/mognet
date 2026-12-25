import { defaultAgent, installed, NONE } from '../agents/installed.mjs';
import { LEVELS, OLLAMA } from '../config.mjs';
import { kbTools } from '../kb.mjs';
import { assertLocal, modelFor } from '../models.mjs';

const SURE = 0.6; // below this confidence the prompt stays with the default agent

const criteria = {
  // The work of the default agent, whichever it is: the name is the one the thresholds were measured with.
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
const levelOf = ({ choice, confidence }) => (confidence >= SURE && LEVELS.includes(choice) ? choice : 'normal');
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
// The same, when that agent is Codex or Gemini.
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

// `sure`: the confidence needed to leave the default agent. `clear` in the result: the model decided, with that confidence.
// `typedIn`: in the hook, the agent the user is typing to. That one, or else the default agent, is the home: it keeps
// what the model is unsure about, and what goes to an agent that is not installed. The criterion `claude` describes work
// in the project, so it means the home. `stays`: typed to Codex or Gemini, so quota must not move the prompt either.
export async function classify(prompt, { sure = SURE, timeout, home: typedIn } = {}) {
  const home = typedIn ?? defaultAgent();
  const keep = (level, reason, clear) => {
    if (!home) throw new Error(NONE);
    return { to: home, level, reason, ...(clear && { clear }), ...(typedIn && typedIn !== 'claude' && { stays: true }) };
  };
  if (isPrivate(prompt)) return { to: 'local', level: 'normal', reason: 'rule: private words' };
  if (COORDINATE.test(prompt) || COORDINATE_HOME[home]?.test(prompt)) return keep('normal', 'rule: coordinates other agents');
  try {
    const answers = await decide(prompt, {
      to: { type: 'choice', instructions: 'Which assistant should handle this user request?', criteria },
      level: difficulty,
    }, timeout);
    if (!Object.hasOwn(criteria, answers.to.choice) || !Number.isFinite(answers.to.confidence)) {
      throw new Error('invalid destination or confidence');
    }
    const choice = answers.to.choice === 'gemini' ? 'agy' : answers.to.choice;
    const confidence = answers.to.confidence;
    const level = levelOf(answers.level);
    if (choice === 'local' && !modelFor('local')) return keep(level, 'rule: no local model');
    // The local model cannot read the KB.
    if (choice === 'local' && kbTools().length && /\b(kb|cartographer)\b/i.test(prompt)) return keep(level, 'rule: needs the KB');
    const threshold = choice === 'local' ? Math.max(sure, SURE_LOCAL) : sure;
    if (choice !== 'claude' && confidence < threshold) return keep(level, `unsure (${choice} ${confidence.toFixed(2)})`);
    const reason = `${modelFor('decision')} ${confidence.toFixed(2)}`;
    if (choice === 'claude') return keep(level, reason, true);
    if (choice !== 'local' && choice !== home && !installed(choice)) return keep(level, `${choice} is not installed`);
    return { to: choice, level, clear: true, reason };
  } catch (e) {
    return keep('normal', `no decision: ${e.message}`);
  }
}

// Asked on follow-ups, only to suggest a clean start: the conversation is never switched by itself.
export async function isNewTask(previous, next, { timeout, sure = 0.85 } = {}) {
  try {
    const answers = await decide({ previous_request: previous, next_request: next }, {
      fresh: { type: 'noul', instructions: 'Is next_request a different task that does not need anything from previous_request?' },
    }, timeout);
    return answers.fresh.noul >= sure;
  } catch {
    return false;
  }
}
