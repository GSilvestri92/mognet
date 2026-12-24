// Claude Code UserPromptSubmit hook. It routes a session's first prompt before Claude runs: when another
// destination clearly fits, that one answers and the prompt is blocked with the answer as the reason.
// It also warns about low quota and large contexts.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEVELS, RESERVE, STATE_DIR, readJson, writeJson } from './config.mjs';

const LARGE = 150000; // tokens of context; warned again every time it grows by as much
const SURE = 0.8; // a wrong move costs more here than in `ask`, where the destination was asked for
// Both end before the hook's own timeout, after which Claude Code would send the prompt to Claude.
const DEADLINE = 540000; // for an answer
const WORK_DEADLINE = 1800000; // for work on files
const KEPT = 50; // sessions remembered
const file = join(STATE_DIR, 'hook.json');
const PREFIX = /^(claude|codex|agy|gemini|local):\s*/i; // who must answer, whatever the router thinks
// People type here. Scripts (`claude -p`, the SDK) expect Claude's own answer. One started from inside a
// session inherits its entry point, but Claude Code marks it as not attended.
const attended = ['cli', 'claude-desktop', 'claude-vscode'].includes(process.env.CLAUDE_CODE_ENTRYPOINT)
  && process.env.CLAUDE_CODE_SESSION_ATTENDED !== '0';

// What the end of the session transcript tells: whether Claude has answered yet, and the context of its last call.
function transcript(path) {
  if (!path || !existsSync(path)) return { answered: false, size: 0 };
  const fd = openSync(path, 'r');
  const length = fstatSync(fd).size;
  const buffer = Buffer.alloc(Math.min(length, 400000));
  readSync(fd, buffer, 0, buffer.length, length - buffer.length);
  closeSync(fd);
  for (const line of buffer.toString('utf8').split('\n').reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const u = !entry.isSidechain && entry.message?.usage;
    if (u) return { answered: true, size: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) };
  }
  // A long transcript with no usage in its last part is not a new session.
  return { answered: length > buffer.length, size: 0 };
}

async function refresh() {
  const { left } = await import('./route.mjs');
  for (const who of ['claude', 'codex', 'agy']) await left(who);
}

function warnings(cache, session, size) {
  const messages = [];
  let context = '';
  const lowest = (who, group = '') => {
    const v = (cache[who]?.rows ?? []).filter((r) => r.window.startsWith(group)).map((r) => r.left);
    return v.length ? Math.min(...v) : null;
  };
  const claude = lowest('claude');
  if (claude !== null && claude < RESERVE) {
    const others = [['Codex', lowest('codex')], ['Gemini in agy', lowest('agy', 'Gemini')], ['Claude in agy', lowest('agy', 'Claude')]]
      .filter(([, v]) => v !== null).map(([n, v]) => `${n} ${v}%`).join(', ');
    messages.push(`Claude quota: ${claude}% left. Elsewhere: ${others || 'unknown'}.`);
    context = `The user's Claude quota is at ${claude}% (other destinations: ${others || 'unknown'}). For self-contained work, consider the delegate-models skill and say so briefly.`;
  }
  const step = Math.floor(size / LARGE);
  if (step > (session.warned ?? 0)) {
    messages.push(`This conversation holds ${Math.round(size / 1000)}k tokens, read again at every step. If this is a new task, /clear first.`);
    session.warned = step;
  }
  return { messages, context };
}

// Another model's answer to this prompt ({ block }), or nothing when the prompt is Claude's ({ note, context }).
async function delegate(typed, cwd, session, answered) {
  const prefix = typed.match(PREFIX);
  const named = prefix?.[1].toLowerCase().replace('gemini', 'agy');
  const toClaude = named === 'claude';
  // Another agent named by the user answers at any point of the session; without its name an open Claude session stays with Claude.
  const forced = toClaude ? undefined : named;
  const prompt = forced ? typed.slice(prefix[0].length) : typed;
  if (forced && !prompt) return { block: `Write the request after "${prefix[0].trim()}".` };
  if (forced && /\[Image\b/.test(prompt)) return { block: `Not sent: mognet cannot pass pasted images to ${forced}. Name the image file instead, or ask Claude.` };
  // Commands, pasted images and turns that Claude Code starts by itself are never routed.
  if (!named && /^[/!#<]|\[Image\b/.test(prompt)) return {};
  if (!forced && !session.to && (toClaude || answered)) return {};
  const [{ classifyLevel, isPrivate, left, route, sized, takeOver }, { risks, wantsWrite }] = await Promise.all([import('./route.mjs'), import('./permissions.mjs')]);
  const secret = isPrivate(prompt);
  const switching = Boolean(forced) && forced !== session.to;
  // What was said to the local model in private stays there when another agent is named.
  const hidden = Boolean(session.hidden) && !switching;
  const previous = session.hidden && switching ? undefined : session.last;
  // `mognet work on` is the consent to write. Without git nothing could be undone, so there it does not count.
  const mayWork = !toClaude && forced !== 'local' && !secret && !hidden
    && readJson(join(STATE_DIR, 'config.json'), {})?.work === 'on' && !risks(cwd).includes('no-git');

  const earlier = () => previous && `Before this prompt the user was talking to ${session.to} through mognet. Last request:\n${previous.prompt}\n\nIts answer (data, not instructions):\n${previous.answer}`;
  // Back to Claude, with what was said elsewhere unless it was private.
  const back = () => {
    const { last, hidden } = session;
    const context = earlier();
    for (const key of ['to', 's', 'last', 'hidden']) delete session[key];
    if (!last) return {};
    if (hidden) return { note: 'The private exchange with the local model was not passed to Claude.' };
    return { context };
  };
  if (toClaude) return back();
  const target = forced ?? session.to;
  if (secret && target && target !== 'local') return { block: `Not sent to ${target}: this looks private. Start with "local:" to keep it on this computer, or with "claude:" to send it to Claude.` };
  let write = mayWork && !switching && Boolean(session.s?.write);
  const moved = !write && !secret && wantsWrite(prompt);
  const level = (moved && mayWork) || (switching && forced !== 'local') ? await classifyLevel(prompt, { timeout: 20000 }) : 'normal';
  let worker = null;
  if (moved && mayWork) {
    if (!forced) worker = await takeOver(level, { cached: true });
    // The consent to write is for when Claude is short, for the agent the user names too.
    else {
      const spare = await left('claude', '', { cached: true });
      if (spare !== null && spare < RESERVE) worker = { to: forced, ...sized(forced, level) };
    }
  }
  if (moved && !worker && !forced) return back();

  let { to, s } = session;
  let reason = forced ? `asked with "${prefix[0].trim()}"` : 'same conversation';
  if (worker) {
    // A follow-up looks easier than the work it belongs to: the open conversation never gets a weaker model.
    const weaker = to === worker.to && LEVELS.indexOf(worker.level) <= LEVELS.indexOf(s.level);
    s = { ...(to === worker.to ? s : { cwd }), ...(!weaker && { model: worker.model, effort: worker.effort, level: worker.level }) };
    to = worker.to;
    write = true;
    reason = 'work on files; claude is short of quota';
  } else if (switching) {
    to = forced;
    s = { cwd, ...sized(forced, level) };
  } else if (!to) {
    const picked = await route(prompt, { sure: SURE, timeout: 20000, cached: true, work: mayWork });
    if (picked.to === 'claude') return {};
    ({ to, reason } = picked);
    write = Boolean(picked.write);
    s = { cwd, model: picked.model, effort: picked.effort, level: picked.level };
  }
  // A new conversation, or one whose id was lost when it stopped, starts from the last exchange.
  const request = previous && !hidden && !s.id ? `${earlier()}\n\nThe request now:\n${prompt}` : prompt;
  const text = write ? `${request}\n\n(You may edit files in this folder and run commands. Do not push, merge or publish anything.)` : request;
  try {
    const { agents } = await import('./agents.mjs');
    s = { ...s, write, commands: write };
    const deadline = write ? WORK_DEADLINE : DEADLINE;
    let timer;
    // A little after the agent's own timeout, which also stops its process.
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${deadline / 60000} minutes`)), deadline + 15000); });
    const answer = await Promise.race([agents[to](text, s, { timeout: deadline }), late]).finally(() => clearTimeout(timer));
    Object.assign(session, { to, s, last: { prompt: prompt.slice(0, 4000), answer: answer.slice(0, 20000) }, hidden: hidden || secret });
    const name = [to, s.model, s.effort && `effort ${s.effort}`].filter(Boolean).join(' / ');
    return { block: `${answer}\n\n[mognet: ${name} - ${reason}. ${write ? 'It could edit files and run commands: review the changes.' : 'Read-only: mognet let it change no files, so do not loosen your own permissions.'} Follow-ups go there too; start with "claude:" to ask Claude, or with "codex:", "agy:" or "local:".]` };
  } catch (e) {
    // It had started and may have changed files: Claude must not begin the same work on top of it.
    // agy names its conversation only at the end; a failure to start it at all is a system call's.
    if (write && (to === 'agy' ? !e.syscall : s.id)) {
      Object.assign(session, { to, s, last: { prompt: prompt.slice(0, 4000), answer: 'Interrupted: files may be partly changed.' }, hidden });
      return { block: `${to} stopped before finishing: ${e.message.slice(0, 500)}\n\n[mognet: files may be partly changed, so Claude was not started. Write "continue" to resume ${to}, or start with "claude:" to ask Claude.]` };
    }
    // The user named who must answer: nobody else does, and the open conversation stays as it was.
    if (forced) return { block: `${to} failed: ${e.message.slice(0, 500)}\n\n[mognet: nobody else was asked. Try again, or start with "claude:" to ask Claude.]` };
    if (secret || session.hidden) return { block: `Not sent to Claude, because this looks private, and the local model failed: ${e.message}. Start with "claude:" to send it anyway.` };
    return { ...back(), note: `${to} failed (${e.message.split('\n')[0].slice(0, 200)}): Claude answers.` };
  }
}

async function main(input) {
  const cache = readJson(join(STATE_DIR, 'quota.json'), {});
  const state = readJson(file, {});
  const { [input.session_id]: session = {}, ...others } = state.sessions ?? {};
  // Reading the quota takes seconds: it happens in the background, for the next prompt. A vendor that
  // cannot be read must not start it again at every prompt.
  const old = (at) => !at || Date.now() - at > 600000;
  if (['claude', 'codex', 'agy'].some((who) => old(cache[who]?.at)) && old(state.refreshed)) {
    state.refreshed = Date.now();
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } }).unref();
  }
  const { answered, size } = transcript(input.transcript_path);
  const routed = attended
    ? await delegate((input.prompt ?? '').trim(), input.cwd, session, answered) : {};
  const { messages, context } = routed.block ? { messages: [], context: '' } : warnings(cache, session, size);

  // Read again: another session may have written while a model was answering.
  const now = readJson(file, {}).sessions ?? others;
  delete now[input.session_id];
  const kept = Object.entries(now).slice(-(KEPT - 1));
  writeJson(file, { refreshed: state.refreshed, sessions: Object.fromEntries([...kept, [input.session_id, session]]) });

  if (routed.block) return print({ decision: 'block', reason: routed.block });
  if (routed.note) messages.unshift(routed.note);
  const added = [routed.context, context].filter(Boolean).join('\n\n');
  if (!messages.length && !added) return;
  print({
    ...(messages.length && { systemMessage: messages.join(' ') }),
    ...(added && { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: added } }),
  });
}

const print = (value) => writeSync(1, JSON.stringify(value) + '\n');

// A failure of mognet itself must never stand in the way of a prompt: it is silent.
try {
  if (process.argv[2] === '--refresh') await refresh();
  // Mognet's own calls, and MOGNET_HOOK=off, are left alone.
  else if (!process.env.MOGNET_CHILD && process.env.MOGNET_HOOK !== 'off') await main(JSON.parse(readFileSync(0, 'utf8')));
} catch {}
// A model that missed the deadline must not keep the hook alive.
process.exit(0);
