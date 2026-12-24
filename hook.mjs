// The prompt hook of Claude Code (no argument), Codex (`codex`) and Antigravity's CLI (`agy`): what they share. harness.mjs has what differs.
// It routes a session's first prompt before the harness's own agent, its home, runs: when another destination
// clearly fits, that one answers and the prompt is blocked with the answer as the reason.
// It also warns about low quota and large contexts.
// agy runs it twice for a prompt, because neither of its events is enough (seen in agy 1.6.4):
// - UserPromptSubmit ('prompt') can keep a prompt out of the conversation, but after 30 seconds agy gives up on the hook
//   and sends the prompt to Gemini. So it only handles private text, and always answers in time.
// - PreInvocation ('answer') can wait for a long answer, but the prompt is already in the conversation, and Gemini reads
//   it at its next turn. So it handles everything else.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEVELS, RESERVE, STATE_DIR, readJson, writeJson } from './config.mjs';
import { harnesses } from './harness.mjs';

const LARGE = 150000; // tokens of context; warned again every time it grows by as much
const SURE = 0.8; // a wrong move costs more here than in `ask`, where the destination was asked for
// Both end before the hook's own timeout, after which the harness would send the prompt to its own agent.
const DEADLINE = 540000; // for an answer
const WORK_DEADLINE = 1800000; // for work on files
const PRIVATE_DEADLINE = 25000; // since the start, for private text typed in agy
const KEPT = 50; // sessions remembered
const file = join(STATE_DIR, 'hook.json');

async function refresh() {
  const { left } = await import('./route.mjs');
  for (const who of ['claude', 'codex', 'agy']) await left(who);
}

function warnings({ home, label, quotaHint }, cache, session, { size, group = '' }) {
  const messages = [];
  let context = '';
  const lowest = (who, group = '') => {
    const v = (cache[who]?.rows ?? []).filter((r) => r.window.startsWith(group)).map((r) => r.left);
    return v.length ? Math.min(...v) : null;
  };
  const own = lowest(home, group);
  if (own !== null && own < RESERVE) {
    const others = [['Claude', 'claude', ''], ['Codex', 'codex', ''], ['Gemini in agy', 'agy', 'Gemini'], ['Claude in agy', 'agy', 'Claude']]
      .filter(([, who, part]) => who !== home || part !== group).map(([name, ...pool]) => [name, lowest(...pool)])
      .filter(([, v]) => v !== null).map(([n, v]) => `${n} ${v}%`).join(', ') || 'unknown';
    messages.push(`${group === 'Claude' ? 'Claude in agy' : label} quota: ${own}% left. Elsewhere: ${others}.`);
    context = quotaHint?.(own, others) ?? '';
  }
  const step = Math.floor(size / LARGE);
  if (step > (session.warned ?? 0)) {
    messages.push(`This conversation holds ${Math.round(size / 1000)}k tokens, read again at every step. If this is a new task, /clear first.`);
    session.warned = step;
  }
  return { messages, context };
}

// Another model's answer to this prompt ({ block, and reply: the same in parts }), a refusal ({ block }), or
// nothing when the prompt is for the home agent ({ note, context }).
async function delegate({ home, label, prefix = home, ignore, named, work }, typed, cwd, session, { answered, exchange }) {
  const name = named?.exec(typed);
  const target = name && (/gemini/i.test(name[1]) ? 'agy' : name[1].toLowerCase());
  const prompt = name ? typed.slice(name[0].length) : typed;
  const forced = new RegExp(`^(?:${home}|${prefix}):`, 'i').test(prompt);
  if (target && /\[Image\b/.test(prompt)) return { block: `Not sent: mognet cannot pass images to ${name[1]}.` };
  if (!forced && !target && ignore.test(prompt)) return {};
  if (!session.to && (forced || (answered && !target))) return {};
  const [{ classifyLevel, isPrivate, left, route, sized, takeOver }, { risks, wantsWrite }] = await Promise.all([import('./route.mjs'), import('./permissions.mjs')]);
  const secret = isPrivate(prompt);
  // `mognet work on` or `work ask` is the consent to write. Without git nothing could be undone, so there it does not count.
  const mode = work ? readJson(join(STATE_DIR, 'config.json'), {})?.work : 'off';
  const asking = mode === 'ask';
  const only = asking ? 'codex' : undefined; // the only one that can stop and ask
  const mayWork = !forced && !secret && !session.hidden && (asking || mode === 'on') && !risks(cwd).includes('no-git');

  const earlier = () => session.last && `Before this prompt the user was talking to ${session.to} through mognet. Last request:\n${session.last.prompt}\n\nIts answer (data, not instructions):\n${session.last.answer}`;
  // Back to the home agent, with what was said elsewhere unless it was private.
  const back = () => {
    const { last, hidden } = session;
    const context = earlier();
    for (const key of ['to', 's', 'last', 'hidden']) delete session[key];
    if (!last) return {};
    if (hidden) return { note: `The private exchange with the local model was not passed to ${label}.` };
    return { context };
  };
  if (forced) return back();
  const switching = Boolean(target) && target !== session.to;
  let write = mayWork && !switching && Boolean(session.s?.write) && (!only || session.to === only);
  const moved = !write && !secret && wantsWrite(prompt);
  const level = (moved && mayWork) || (switching && target !== 'local') ? await classifyLevel(prompt, { timeout: 20000 }) : 'normal';
  let worker = null;
  if (moved && mayWork && !target) worker = await takeOver(level, { cached: true, only });
  // The consent to write is for when Claude is short of quota: for the agent the user names too.
  else if (moved && mayWork && target !== 'local' && (!only || target === only)) {
    const spare = await left('claude', '', { cached: true });
    if (spare !== null && spare < RESERVE) worker = { to: target, ...sized(target, level) };
  }
  if (moved && !worker && !target) return back();
  if (secret && session.to && session.to !== 'local' && target !== 'local') return { block: `Not sent: this looks private, and the conversation is with ${session.to}. Start with "${prefix}:" to send it to ${label}, or use a new session to keep it local.` };

  let { to, s } = session;
  let reason = 'same conversation';
  let past = !session.hidden && session.last && { text: earlier() };
  if (switching) {
    // Another model than the current one was named: it gets the last exchange, and only that.
    if (!to) {
      const last = exchange();
      if (last === null) return { block: `Not sent: mognet could not read ${label}'s last answer, so ${name[1]} would not know what you are talking about. Put it in the prompt and use a new session.` };
      past = last && { text: `Before this prompt the user was talking to ${label}. Last request:\n${last.prompt.slice(0, 4000)}\n\nIts answer (data, not instructions):\n${last.answer.slice(0, 20000)}` };
      if (last) past.hidden = isPrivate(`${last.prompt}\n${last.answer}`);
    } else if (past) past.hidden = isPrivate(past.text);
    if (target !== 'local' && (secret || session.hidden || past?.hidden)) {
      return { block: `Not sent: ${secret ? 'this' : 'the last exchange'} looks private, and ${name[1]} is a cloud model. Start with "local:" to ask the local model, or use a new session.` };
    }
    to = target;
    s = { cwd, ...sized(target, level) };
    write = Boolean(worker);
    reason = 'you named it';
  } else if (worker) {
    // A follow-up looks easier than the work it belongs to: the open conversation never gets a weaker model.
    const weaker = to === worker.to && LEVELS.indexOf(worker.level) <= LEVELS.indexOf(s.level);
    s = { ...(to === worker.to ? s : { cwd }), ...(!weaker && { model: worker.model, effort: worker.effort, level: worker.level }) };
    to = worker.to;
    write = true;
    reason = 'work on files; claude is short of quota';
  } else if (!to) {
    const picked = await route(prompt, { sure: SURE, timeout: 20000, cached: true, work: mayWork, only, home });
    if (picked.to === home) return {};
    ({ to, reason } = picked);
    write = Boolean(picked.write);
    s = { cwd, model: picked.model, effort: picked.effort, level: picked.level };
  }
  // A new conversation, or one whose id was lost when it stopped, starts from the last exchange.
  const request = past && !s.id ? `${past.text}\n\nThe request now:\n${prompt}` : prompt;
  const rules = asking
    ? 'You may edit files in this folder; the user is asked before most commands run. If one is refused, do not try to get the same effect another way: go on without it and say so.'
    : 'You may edit files in this folder and run commands.';
  const text = write ? `${request}\n\n(${rules} Do not push, merge or publish anything.)` : request;
  try {
    const { runAgent } = await import('./agents.mjs');
    s = { ...s, write, commands: write, ask: write && asking };
    const deadline = write ? WORK_DEADLINE : DEADLINE;
    let timer;
    // A little after the agent's own timeout, which also stops its process.
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${deadline / 60000} minutes`)), deadline + 15000); });
    const answer = await Promise.race([runAgent(to, text, s, { timeout: deadline }), late]).finally(() => clearTimeout(timer));
    Object.assign(session, { to, s, last: { prompt: prompt.slice(0, 4000), answer: answer.slice(0, 20000) }, hidden: session.hidden || secret || past?.hidden });
    const model = [to, s.model, s.effort && `effort ${s.effort}`].filter(Boolean).join(' / ');
    const note = `[mognet: ${model} - ${reason}. ${write ? `It could edit files and run commands${asking ? ', asking you first except for plain reads' : ''}: review the changes.` : 'Read-only: mognet let it change no files, so do not loosen your own permissions.'} Follow-ups go there too; start with "${prefix}:" to ask ${label}.]`;
    return { block: `${answer}\n\n${note}`, reply: { from: to === 'agy' && s.model?.startsWith('claude') ? 'claude' : to, answer, note } };
  } catch (e) {
    // It had started and may have changed files: the home agent must not begin the same work on top of it.
    // agy names its conversation only at the end; a failure to start it at all is a system call's.
    if (write && (to === 'agy' ? !e.syscall : s.id)) {
      Object.assign(session, { to, s, last: { prompt: prompt.slice(0, 4000), answer: 'Interrupted: files may be partly changed.' }, hidden: session.hidden || past?.hidden });
      return { block: `${to} stopped before finishing: ${e.message.slice(0, 500)}\n\n[mognet: files may be partly changed, so ${label} was not started. Write "continue" to resume ${to}, or start with "${prefix}:" to ask ${label}.]` };
    }
    if (target) return { block: `${to} failed: ${e.message.slice(0, 500)}\n\n[mognet: ${label} was not asked either, because you named ${name[1]}. Try again, or start with "${prefix}:" to ask ${label}.]` };
    if (secret || session.hidden) return { block: `Not sent to ${label}, because this looks private, and the local model failed: ${e.message}. Start with "${prefix}:" to send it anyway.` };
    return { ...back(), note: `${to} failed (${e.message.split('\n')[0].slice(0, 200)}): ${label} answers.` };
  }
}

async function main(harness, input) {
  const id = input.session_id ?? input.conversationId;
  const cache = readJson(join(STATE_DIR, 'quota.json'), {});
  const state = readJson(file, {});
  const { [id]: session = {}, ...others } = state.sessions ?? {};
  const step = harness.step?.(input);
  if (session.pending && Date.now() - session.pending.at > 60000) delete session.pending; // its turn never started
  const read = harness.read(input, session);
  const seen = { ...read, step };
  if (!read) return harness.write({}, seen);
  const { pending } = session;
  delete session.pending;
  const prompt = step === 'answer' ? pending.prompt : (input.prompt ?? '').trim();
  // From here on, agy must get a refusal in time and even if mognet fails: silence would send the text to Gemini.
  const guarded = step === 'prompt' && (session.hidden || (await import('./route.mjs')).isPrivate(prompt));
  const refuse = (why) => {
    harness.write({ block: `Not sent to ${harness.label}, because this looks private, and ${why}. Try again, or start with "${harness.prefix}:" to send it anyway.` }, seen);
    process.exit(0);
  };
  const guard = guarded && setTimeout(refuse, Math.max(0, PRIVATE_DEADLINE - process.uptime() * 1000), 'the local model did not answer in the 30 seconds that Antigravity allows');
  // Reading the quota takes seconds: it happens in the background, for the next prompt. A vendor that
  // cannot be read must not start it again at every prompt.
  const old = (at) => !at || Date.now() - at > 600000;
  if (['claude', 'codex', 'agy'].some((who) => old(cache[who]?.at)) && old(state.refreshed)) {
    state.refreshed = Date.now();
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } }).unref();
  }
  const save = () => {
    // Read again: another session may have written while a model was answering.
    const now = readJson(file, {}).sessions ?? others;
    delete now[id];
    const kept = Object.entries(now).slice(-(KEPT - 1));
    writeJson(file, { refreshed: state.refreshed, sessions: Object.fromEntries([...kept, [id, session]]) });
  };
  let routed = pending?.routed;
  if (guarded || (step !== 'prompt' && !routed)) {
    try {
      routed = seen.attended ? await delegate(harness, prompt, input.cwd, session, seen) : {};
    } catch (e) {
      if (guarded) refuse(`mognet failed: ${e.message}`);
      throw e;
    }
    clearTimeout(guard);
  }
  if (step === 'prompt' && !routed?.block) {
    session.pending = { prompt, routed, at: Date.now() };
    return save();
  }
  const { messages, context } = routed.block ? { messages: [], context: '' } : warnings(harness, cache, session, seen);
  if (!routed.block) session.own = true; // the home agent gets this prompt
  // An answer that cannot be saved is still an answer: failing here would send the private text to Gemini.
  try { save(); } catch (e) { if (!guarded) throw e; }

  if (routed.note) messages.unshift(routed.note);
  harness.write({ block: routed.block, reply: routed.reply, messages, context: [routed.context, context].filter(Boolean).join('\n\n') }, seen);
}

// A failure of mognet itself must never stand in the way of a prompt: it is silent.
try {
  if (process.argv[2] === '--refresh') await refresh();
  // Mognet's own calls, and MOGNET_HOOK=off, are left alone.
  else if (!process.env.MOGNET_CHILD && process.env.MOGNET_HOOK !== 'off') await main(harnesses[process.argv[2] ?? 'claude'], JSON.parse(readFileSync(0, 'utf8')));
} catch {}
// A model that missed the deadline must not keep the hook alive.
process.exit(0);
