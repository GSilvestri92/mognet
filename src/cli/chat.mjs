import { createInterface } from 'node:readline';
import { agents } from '../agents/agents.mjs';
import { typed } from '../config.mjs';
import { route } from '../routing/route.mjs';
import { forget, load, save } from '../state.mjs';
import { label, turn, verify } from './turn.mjs';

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

async function handleLine(line, last, confirm) {
  const [command, ...args] = line.split(/\s+/);
  switch (command) {
    case '': return last;
    case '/new':
      reset();
      return undefined;
    case '/check':
      if (!last) throw new Error('nothing to check: no answer yet in this chat');
      await verify(last, confirm);
      return last;
    case '/write':
    case '/auto':
      if (args.length !== 1 || !['on', 'off'].includes(args[0])) throw new Error(`usage: ${command} on|off`);
      if (command === '/write') setWrite(args[0] === 'on');
      else setAuto(args[0] === 'on');
      return last;
    case '/to': return turn(args.slice(1).join(' '), { to: args[0] }, confirm);
    default: return turn(line, {}, confirm);
  }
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
  lines.on('close', () => { closed = true; });
  let last; // the exchange /check looks at; kept in memory only
  lines.prompt();
  // One iterator for both the prompts and the answers to questions, so that no line is read twice.
  const input = lines[Symbol.asyncIterator]();
  const confirm = async (question) => {
    process.stderr.write(question);
    const { value, done } = await input.next();
    return !done && yes(value);
  };
  for await (const value of input) {
    const line = value.trim();
    if (/^\/exit(?:\s|$)/.test(line)) break;
    try {
      last = await handleLine(line, last, confirm);
    } catch (error) {
      console.error(error.message);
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
  const open = { claude: 'claude --resume', codex: `${typed('codex')} resume`, agy: `${typed('agy')} --conversation` };
  for (const [name, s] of Object.entries(sessions)) {
    console.log(`${name === current ? '*' : ' '} ${label(name, s, auto)}  in ${s.cwd}${open[name] ? `\n    open it: ${open[name]} ${s.id}` : ''}`);
  }
}

export function reset() {
  forget(process.cwd());
  console.log('conversations forgotten');
}
