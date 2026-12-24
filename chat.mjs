// A conversation stays with the subscription and model that took its first prompt.
import { createInterface } from 'node:readline';
import { agents, runAgent } from './agents.mjs';
import { check } from './check.mjs';
import { RESERVE } from './config.mjs';
import { resolveWrite, wantsWrite } from './permissions.mjs';
import { classifyLevel, isNewTask, isPrivate, left, route, sized } from './route.mjs';
import { forget, load, save } from './state.mjs';

function label(name, s, auto = false) {
  const permission = auto ? 'auto-write' : s.write && 'can edit files';
  return [name, s.model, s.effort && `effort ${s.effort}`, name !== 'local' && permission].filter(Boolean).join(' / ');
}
const usage = 'usage: node mognet.mjs ask [--new] [--full] [--check] [--auto|--write|--read-only] [--to claude|codex|agy|local] [--model <name>] "<prompt>"';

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
  let name = options.to ?? state.current;
  let picked = {};
  if (!name) {
    picked = await route(prompt, { write: options.write });
    name = picked.to;
    // The local model cannot edit files; a private request stays there all the same.
    if (name === 'local' && !isPrivate(prompt) && (options.write || (auto && wantsWrite(prompt)))) {
      name = 'claude';
      picked = { ...sized('claude', picked.level), reason: 'writing needs an agent' };
    }
    console.error(`[router: ${label(name, picked, auto)} - ${picked.reason}]`);
  }
  if (!Object.hasOwn(agents, name)) throw new Error(usage);
  if (name !== 'local' && isPrivate(prompt) && !await confirm?.(`This looks private. Send it to ${name}? [y/N] `)) {
    throw new Error('nothing sent: private text needs confirmation');
  }
  // A destination named by the user still gets the model that fits the request.
  if (!state.sessions[name] && !options.model && !picked.level && name !== 'local') picked = sized(name, await classifyLevel(prompt));
  const s = { model: picked.model, effort: picked.effort, level: picked.level, ...state.sessions[name], cwd };
  if (options.model && options.model !== s.model) {
    s.model = options.model;
    delete s.effort; // it was chosen for the other model
  }
  if (options.full) s.full = true;
  const effective = await resolveWrite({ name, prompt, s, options, auto, confirm });
  // An automatic grant expires with auto mode. Explicit grants remain.
  const consent = auto && !options.write && name !== 'local' ? Boolean(s.write) : effective;
  if (s.id && name !== 'local') {
    const spare = await left(name, name === 'agy' ? (s.model?.startsWith('claude') ? 'Claude' : 'Gemini') : '');
    if (spare !== null && spare < RESERVE) console.error(`[${name} has ${spare}% left: "new" would send the next task elsewhere]`);
    if (s.last && (await isNewTask(`${s.first}\n${s.last}`, prompt))) console.error('[this looks like a new task: "new" starts clean, and costs less]');
  }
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
async function verify(exchange, confirm) {
  try {
    const { to, model, verdict, cut } = await check(exchange, confirm);
    console.log(`\n--- checked by ${label(to, { model })} ---\n${verdict}`);
    if (cut) console.error('[the text was too long: only the first part was checked]');
  } catch (e) {
    console.error(`[not checked: ${e.message}]`);
  }
}

export function parse(argv) {
  const options = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--to' || arg === '--model') {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
      if (arg === '--to' && !Object.hasOwn(agents, value)) throw new Error(`unknown destination: ${value}`);
      options[arg.slice(2)] = value;
    } else if (['--new', '--full', '--write', '--auto', '--check'].includes(arg)) options[arg.slice(2)] = true;
    else if (arg === '--read-only') options.readOnly = true;
    else if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`);
    else words.push(arg);
  }
  return { options, prompt: words.join(' ') };
}

export async function ask(argv) {
  const { options, prompt } = parse(argv);
  await turn(prompt, options, process.stdin.isTTY ? confirmOnce : undefined);
}

const yes = (answer) => /^(y|yes|s|si|sì)$/i.test(answer.trim());

async function confirmOnce(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise((done) => {
    terminal.once('close', () => done(''));
    terminal.question(question, done);
  });
  terminal.close();
  return yes(answer);
}

// Allows or forbids writing in the open conversation.
function setWrite(value) {
  const state = load(process.cwd());
  const s = state.sessions[state.current];
  if (!s || state.current === 'local') return console.error('no open conversation that can edit files');
  s.write = value;
  if (!value) state.auto = false;
  save(process.cwd(), state);
  console.error(`[${label(state.current, s, state.auto)}${value ? '' : ' / read-only'}]`);
}

// Toggles opt-in auto mode: normal routing/sticky sessions, file edits allowed without prompting.
export function setAuto(value, revoke = false) {
  const state = load(process.cwd());
  state.auto = Boolean(value);
  if (revoke) for (const s of Object.values(state.sessions)) s.write = false;
  save(process.cwd(), state);
  const current = state.sessions[state.current];
  console.error(`[auto mode: ${state.auto ? 'on' : 'off'}${current ? ` / ${label(state.current, current, state.auto)}` : ''}]`);
}

// Interactive loop: type, read, type again. /new, /to <name> [prompt], /write on|off, /auto on|off, /check, /exit.
export async function chat(argv = []) {
  const { options, prompt } = parse(argv);
  if (prompt || Object.keys(options).some((key) => !['auto', 'readOnly'].includes(key))) {
    throw new Error('usage: node mognet.mjs chat [--auto|--read-only]');
  }
  if (options.readOnly) setAuto(false, true);
  else if (options.auto) setAuto(true);
  const lines = createInterface({ input: process.stdin, output: process.stderr, prompt: '> ' });
  console.error('/new starts over, /to <claude|codex|agy|local> <prompt> forces a destination, /check has another model check the last answer, /write on|off, /auto on|off, /exit leaves.');
  let closed = false;
  let last; // the exchange /check looks at; kept in memory only
  lines.on('close', () => (closed = true));
  lines.prompt();
  // One iterator for both the prompts and the answers to questions, so that no line is read twice.
  const input = lines[Symbol.asyncIterator]();
  const confirm = async (question) => {
    process.stderr.write(question);
    const { value, done } = await input.next();
    return !done && yes(value);
  };
  for (let next = await input.next(); !next.done; next = await input.next()) {
    const [first, ...rest] = next.value.trim().split(/\s+/);
    try {
      if (first === '/exit') break;
      else if (first === '/new') {
        reset();
        last = undefined;
      } else if (first === '/check') {
        if (!last) throw new Error('nothing to check: no answer yet in this chat');
        await verify(last, confirm);
      }
      else if (first === '/write' || first === '/auto') {
        if (rest.length !== 1 || !['on', 'off'].includes(rest[0])) throw new Error(`usage: ${first} on|off`);
        if (first === '/write') setWrite(rest[0] === 'on');
        else setAuto(rest[0] === 'on');
      } else if (first === '/to') last = await turn(rest.slice(1).join(' '), { to: rest[0] }, confirm);
      else if (first) last = await turn(next.value.trim(), {}, confirm);
    } catch (e) {
      console.error(e.message);
    }
    if (!closed) lines.prompt();
  }
  lines.close();
}

export async function preview(prompt) {
  if (!prompt) throw new Error('usage: node mognet.mjs route "<prompt>"');
  const picked = await route(prompt);
  console.log(`${label(picked.to, picked)}  (${picked.reason})`);
}

export function session() {
  const { current, auto, sessions } = load(process.cwd());
  if (auto) console.log('auto mode: on');
  if (!Object.keys(sessions).length) return console.log('no open conversation');
  const open = { claude: 'claude --resume', codex: 'codex.cmd resume', agy: 'agy.cmd --conversation' };
  for (const [name, s] of Object.entries(sessions)) {
    console.log(`${name === current ? '*' : ' '} ${label(name, s, auto)}  in ${s.cwd}${open[name] ? `\n    open it: ${open[name]} ${s.id}` : ''}`);
  }
}

export function reset() {
  forget(process.cwd());
  console.log('conversations forgotten');
}
