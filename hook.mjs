// The prompt hook of Claude Code (no argument), Codex (`codex`) and Antigravity's CLI (`agy`): what they share. harness.mjs has what differs.
// It routes a session's first prompt before the harness's own agent, its home, runs: when another destination
// clearly fits, that one answers and the prompt is blocked with the answer as the reason.
// It also warns about low quota and large contexts, and with `new:` hands the essentials to the next conversation.
// agy runs it twice for a prompt, because neither of its events is enough (seen in agy 1.6.4):
// - UserPromptSubmit ('prompt') can keep a prompt out of the conversation, but after 30 seconds agy gives up on the hook
//   and sends the prompt to Gemini. So it only handles private text, and always answers in time.
// - PreInvocation ('answer') can wait for a long answer, but the prompt is already in the conversation, and Gemini reads
//   it at its next turn. So it handles everything else.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESERVE, STATE_DIR, readJson, writeJson } from './src/config.mjs';
import { AGENTS, installed } from './src/agents/installed.mjs';
import { quotaCache, quotaRows, summarize } from './src/routing/availability.mjs';
import { isPrivate } from './src/routing/classify.mjs';
import { asksHandover, contextHint, leaveHandover, takeHandover } from './src/hooks/context.mjs';
import { delegate } from './src/hooks/delegate.mjs';
import { harnesses } from './src/hooks/harness.mjs';

const PRIVATE_DEADLINE = 25000; // since the start, for private text typed in agy
const KEPT = 50; // sessions remembered
const file = join(STATE_DIR, 'hook.json');

const providers = Object.keys(AGENTS).filter(installed);

function refreshIfNeeded(cache, state) {
  // Reading the quota takes seconds: it happens in the background, for the next prompt. A vendor that
  // cannot be read must not start it again at every prompt.
  const old = (at) => !at || Date.now() - at > 600000;
  if (providers.some((who) => old(cache[who]?.at)) && old(state.refreshed)) {
    state.refreshed = Date.now();
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } }).unref();
  }
}

function saveSession(id, session, refreshed) {
  // Read again to keep concurrent sessions and any newer quota refresh.
  const current = readJson(file, {});
  const sessions = current.sessions ?? {};
  delete sessions[id];
  const kept = Object.entries(sessions).slice(-(KEPT - 1));
  writeJson(file, {
    refreshed: Math.max(refreshed ?? 0, current.refreshed ?? 0) || undefined,
    sessions: Object.fromEntries([...kept, [id, session]]),
  });
}

function quotaWarnings({ home, label, quotaHint }, cache, { group = '' }) {
  const messages = [];
  let context = '';
  const lowest = (who, group) => summarize(cache[who]?.rows ?? [], group).left;
  const own = lowest(home, group);
  if (own !== null && own < RESERVE) {
    const others = [['Claude', 'claude', ''], ['Codex', 'codex', ''], ['Gemini in agy', 'agy', 'Gemini'], ['Claude in agy', 'agy', 'Claude']]
      .filter(([, who, part]) => who !== home || part !== group).map(([name, ...pool]) => [name, lowest(...pool)])
      .filter(([, v]) => v !== null).map(([n, v]) => `${n} ${v}%`).join(', ') || 'unknown';
    messages.push(`${group === 'Claude' ? 'Claude in agy' : label} quota: ${own}% left. Elsewhere: ${others}.`);
    context = quotaHint?.(own, others) ?? '';
  }
  return { messages, context };
}

// The note left by `new:` is for the first prompt that the home agent itself gets. With one, the router has no say:
// the work goes on where it was. Commands, a prompt for another agent and private text leave it for the next one.
function handedOver(harness, prompt, cwd, session, { answered }) {
  const kept = prompt.toLowerCase().startsWith(`${harness.prefix ?? harness.home}:`);
  if (answered || session.own || session.to || /^[/!#<]/.test(prompt) || harness.named.test(prompt) || (!kept && isPrivate(prompt))) return undefined;
  const context = takeHandover(harness, cwd);
  return context && { context, note: 'The handover from your earlier conversation was added.' };
}

async function main(harness, input) {
  const id = input.session_id ?? input.conversationId;
  const cache = quotaCache();
  const state = readJson(file, {});
  const session = state.sessions?.[id] ?? {};
  const step = harness.step?.(input);
  if (session.pending && Date.now() - session.pending.at > 60000) delete session.pending; // its turn never started
  const read = harness.read(input, session);
  const seen = { ...read, step };
  if (!read) return harness.write({}, seen);
  const { pending } = session;
  delete session.pending;
  const prompt = step === 'answer' ? pending.prompt : (input.prompt ?? '').trim();
  if (seen.attended && step !== 'answer' && asksHandover(prompt)) {
    return harness.write({ block: leaveHandover(harness, prompt, input.cwd, session, seen) }, seen);
  }
  // From here on, agy must get a refusal in time and even if mognet fails: silence would send the text to Gemini.
  const guarded = step === 'prompt' && (session.hidden || isPrivate(prompt));
  const refuse = (why) => {
    harness.write({ block: `Not sent to ${harness.label}, because this looks private, and ${why}. Try again, or start with "${harness.prefix}:" to send it anyway.` }, seen);
    process.exit(0);
  };
  const guard = guarded && setTimeout(refuse, Math.max(0, PRIVATE_DEADLINE - process.uptime() * 1000), 'the local model did not answer in the 30 seconds that Antigravity allows');
  refreshIfNeeded(cache, state);
  let routed = pending?.routed;
  if (guarded || (step !== 'prompt' && !routed)) {
    try {
      routed = seen.attended ? (step !== 'prompt' && handedOver(harness, prompt, input.cwd, session, seen)) || await delegate(harness, prompt, input.cwd, session, seen) : {};
    } catch (e) {
      if (guarded) refuse(`mognet failed: ${e.message}`);
      throw e;
    }
    clearTimeout(guard);
  }
  if (step === 'prompt' && !routed?.block) {
    session.pending = { prompt, routed, at: Date.now() };
    return saveSession(id, session, state.refreshed);
  }
  const { messages, context } = routed.block ? { messages: [], context: '' } : quotaWarnings(harness, cache, seen);
  const hint = !routed.block && await contextHint(harness, prompt, session, seen, { typed: seen.attended && !harness.ignore.test(prompt) });
  if (hint) messages.push(hint);
  if (!routed.block) session.own = true; // the home agent gets this prompt
  // An answer that cannot be saved is still an answer: failing here would send the private text to Gemini.
  try { saveSession(id, session, state.refreshed); } catch (e) { if (!guarded) throw e; }

  if (routed.note) messages.unshift(routed.note);
  harness.write({ block: routed.block, reply: routed.reply, messages, context: [routed.context, context].filter(Boolean).join('\n\n') }, seen);
}

// A failure of mognet itself must never stand in the way of a prompt: it is silent.
try {
  if (process.argv[2] === '--refresh') {
    for (const who of providers) await quotaRows(who);
  }
  // Mognet's own calls, and MOGNET_HOOK=off, are left alone.
  else if (!process.env.MOGNET_CHILD && process.env.MOGNET_HOOK !== 'off') await main(harnesses[process.argv[2] ?? 'claude'], JSON.parse(readFileSync(0, 'utf8')));
} catch {}
// A model that missed the deadline must not keep the hook alive.
process.exit(0);
