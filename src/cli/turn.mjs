// A conversation stays with the subscription and model that took its first prompt.
import { agents, runAgent } from '../agents/agents.mjs';
import { defaultAgent, NONE } from '../agents/installed.mjs';
import { check } from './check.mjs';
import { RESERVE } from '../config.mjs';
import { resolveWrite, wantsWrite } from '../permissions.mjs';
import { availability } from '../routing/availability.mjs';
import { classifyLevel, isNewTask, isPrivate } from '../routing/classify.mjs';
import { route, sized } from '../routing/route.mjs';
import { load, save } from '../state.mjs';

export function label(name, s, auto = false) {
  const permission = auto ? 'auto-write' : s.write && 'can edit files';
  return [name, s.model, s.effort && `effort ${s.effort}`, name !== 'local' && permission].filter(Boolean).join(' / ');
}
const usage = 'usage: node mognet.mjs ask [--new] [--full] [--check] [--auto|--write|--read-only] [--to claude|codex|agy|local] [--model <name>] "<prompt>"';

async function chooseSession(prompt, options, state, auto, confirm) {
  let name = options.to ?? state.current;
  let picked = {};
  if (!name) {
    picked = await route(prompt, { write: options.write });
    name = picked.to;
    // The local model cannot edit files; a private request stays there all the same.
    if (name === 'local' && !isPrivate(prompt) && (options.write || (auto && wantsWrite(prompt)))) {
      name = defaultAgent();
      if (!name) throw new Error(NONE);
      picked = { ...sized(name, picked.level), reason: 'writing needs an agent' };
    }
    console.error(`[router: ${label(name, picked, auto)} - ${picked.reason}]`);
  }
  if (!Object.hasOwn(agents, name)) throw new Error(usage);
  if (name !== 'local' && isPrivate(prompt) && !await confirm?.(`This looks private. Send it to ${name}? [y/N] `)) {
    throw new Error('nothing sent: private text needs confirmation');
  }
  // A destination named by the user still gets the model that fits the request.
  if (!state.sessions[name] && !options.model && !picked.level && name !== 'local') picked = sized(name, await classifyLevel(prompt));
  const s = { model: picked.model, effort: picked.effort, level: picked.level, ...state.sessions[name] };
  if (options.model && options.model !== s.model) {
    s.model = options.model;
    delete s.effort; // it was chosen for the other model
  }
  if (options.full) s.full = true;
  return { name, s };
}

async function suggestRestart(name, s, prompt) {
  if (!s.id || name === 'local') return;
  const group = s.model?.startsWith('claude') ? 'Claude' : 'Gemini';
  const { left } = await availability(name, name === 'agy' ? group : '');
  if (left !== null && left < RESERVE) console.error(`[${name} has ${left}% left: "new" would send the next task elsewhere]`);
  if (s.last && await isNewTask(`${s.first}\n${s.last}`, prompt)) console.error('[this looks like a new task: "new" starts clean, and costs less]');
}

// One turn: the open conversation goes on; with none, or with --new, the router chooses.
// `confirm` asks the user a yes/no question; without it nobody can be asked.
export async function turn(prompt, options = {}, confirm) {
  if (!prompt.trim()) throw new Error(usage);
  const cwd = process.cwd();
  const state = load(cwd);
  if (options.new) {
    delete state.current;
    state.sessions = {};
  }
  const auto = options.readOnly ? false : Boolean(options.auto ?? state.auto);
  const { name, s } = await chooseSession(prompt, options, state, auto, confirm);
  s.cwd = cwd;
  const effective = await resolveWrite({ name, prompt, s, options, auto, confirm });
  // An automatic grant expires with auto mode. Explicit grants remain.
  const consent = auto && !options.write && name !== 'local' ? Boolean(s.write) : effective;
  await suggestRestart(name, s, prompt);
  const active = { ...s, write: effective };
  const answer = await runAgent(name, prompt, active, { terminal: process.stderr.isTTY });
  active.first ??= prompt.slice(0, 1000);
  active.last = prompt.slice(0, 1000);
  state.current = name;
  state.auto = auto;
  state.sessions[name] = { ...active, write: consent };
  save(cwd, state);
  console.log(answer);
  console.error(`\n[${label(name, active, auto)}]`);
  const exchange = { name, prompt, answer, s: active };
  if (options.check) await verify(exchange, confirm);
  return exchange;
}

// The answer is already printed and saved: a check that fails only says so.
export async function verify(exchange, confirm) {
  try {
    const { to, model, verdict, cut } = await check(exchange, confirm);
    console.log(`\n--- checked by ${label(to, { model })} ---\n${verdict}`);
    if (cut) console.error('[the text was too long: only the first part was checked]');
  } catch (e) {
    console.error(`[not checked: ${e.message}]`);
  }
}
