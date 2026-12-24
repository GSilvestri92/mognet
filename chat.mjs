// A conversation stays with the subscription and model that took its first prompt.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { isNewTask, left, route } from './route.mjs';
import { agyGrant, claudeKb, codexKb } from './kb.mjs';

const stateDir = join(homedir(), '.mognet');
const stateFile = join(stateDir, 'session.json');
const bin = (name) => {
  const path = join(homedir(), '.local', 'bin', `${name}.exe`);
  return existsSync(path) ? path : name;
};
// Model names and session ids reach a shell for Codex: nothing else than these characters.
const safe = (value) => {
  if (!/^[\w.:-]+$/.test(value)) throw new Error(`unexpected characters in "${value}"`);
  return value;
};

function run(command, args, { cwd, input = '', shell = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell, timeout: 900000, env: { ...process.env, MOGNET_CHILD: '1' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error((err || out || `exit ${code}`).trim()))));
    child.stdin.end(input);
  });
}

// A request to change files: a writing verb and something that lives in a project. A false match only costs a question.
const WRITE_VERB = /\b(?:modific\w+|aggiung\w+|corregg\w+|sistema(?:re)?|implement\w*|rinomin\w+|refactor\w*|crea(?:re)?|scriv\w+|elimin\w+|rimuov\w+|aggiorn\w+|fix\w*|add|edit|write|create|delete|remove|rename|update)\b/i;
const WRITE_TARGET = /\b(?:file|codice|code|funzion\w+|function|classe?|test\w*|repo\w*|readme|script|bug|modulo|module)\b|[\w-]+\.(?:m?[jt]sx?|py|md|json|ya?ml|toml|go|rs|cs|java|cpp|css|html|sh|ps1|star|txt)\b/i;
export const wantsWrite = (prompt) => WRITE_VERB.test(prompt) && WRITE_TARGET.test(prompt);

// Why changes in this folder would be hard to review or undo.
export function risks(cwd) {
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const found = [];
    if (git('status', '--porcelain')) found.push('there are uncommitted changes');
    if (/^(main|master)$/.test(git('branch', '--show-current'))) found.push('the branch is main');
    return found;
  } catch {
    return ['this is not a git repository, so git cannot undo them'];
  }
}

// Each agent takes the saved conversation and returns the answer, updating it. Files change only if the user allowed it (s.write).
const agents = {
  async claude(prompt, s) {
    const args = ['-p', '--output-format', 'json', '--permission-mode', s.write ? 'acceptEdits' : 'default'];
    // Without MCP servers and writing tools a call starts about 5 times smaller. --full brings them back.
    if (!s.full) args.push('--strict-mcp-config', '--tools', `Read,Glob,Grep,WebSearch,WebFetch${s.write ? ',Edit,Write' : ''}`, ...claudeKb());
    if (s.id) args.push('--resume', safe(s.id));
    if (s.model) args.push('--model', safe(s.model));
    const reply = JSON.parse(await run(bin('claude'), args, { cwd: s.cwd, input: prompt }));
    if (reply.is_error) throw new Error(reply.result);
    s.id = reply.session_id;
    s.model ??= Object.entries(reply.modelUsage ?? {}).sort((a, b) => b[1].outputTokens - a[1].outputTokens)[0]?.[0];
    return reply.result;
  },

  async codex(prompt, s) {
    const model = (s.model ? ` -c model=${safe(s.model)}` : '') + (s.effort ? ` -c model_reasoning_effort=${safe(s.effort)}` : '') + codexKb();
    const sandbox = s.write ? 'workspace-write' : 'read-only';
    const command = s.id
      ? `codex exec resume --json --skip-git-repo-check -c sandbox_mode=${sandbox}${model} ${safe(s.id)} -`
      : `codex exec --json --skip-git-repo-check -s ${sandbox}${model} -`;
    const out = await run(command, [], { cwd: s.cwd, input: prompt, shell: true });
    const events = out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    s.id ??= events.find((e) => e.type === 'thread.started')?.thread_id;
    const answer = events.filter((e) => e.item?.type === 'agent_message').at(-1)?.item.text;
    if (!answer) throw new Error(events.find((e) => e.type === 'error')?.message ?? 'no answer from codex');
    return answer;
  },

  async agy(prompt, s) {
    const args = ['-p', prompt, '--output-format', 'json', ...agyGrant(s.write ? s.cwd : null)];
    if (s.id) args.push('--conversation', safe(s.id));
    if (s.model) args.push('--model', safe(s.model));
    if (s.effort) args.push('--effort', safe(s.effort));
    const reply = JSON.parse(await run(bin('agy'), args, { cwd: s.cwd }));
    if (reply.status !== 'SUCCESS') throw new Error(reply.error ?? reply.status);
    s.id = reply.conversation_id;
    if (!reply.response.trim()) throw new Error(`agy answered nothing; denied: ${(reply.denied_actions ?? []).map((a) => a.display_name).join(', ') || 'unknown'}`);
    return reply.response.trim();
  },

  async local(prompt, s) {
    s.model ??= 'gemma4:12b';
    // It has no tools: the files the prompt names are attached to it.
    const files = [...new Set(prompt.match(/[\w./\\:-]+\.\w{1,8}/g) ?? [])]
      .map((f) => [f, resolve(s.cwd, f)])
      .filter(([, path]) => existsSync(path) && statSync(path).isFile());
    const attached = files.map(([name, path]) => `<file path="${name}">\n${readFileSync(path, 'utf8')}\n</file>\n\n`).join('');
    const messages = [...(s.messages ?? []), { role: 'user', content: attached + prompt }];
    const res = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      body: JSON.stringify({ model: s.model, messages, stream: false, think: false, truncate: false, options: { num_ctx: 65536 } }),
    });
    const reply = await res.json();
    if (!res.ok || reply.error) throw new Error(reply.error ?? res.status);
    s.messages = [...messages, reply.message];
    s.id = 'local';
    return reply.message.content;
  },
};

const load = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { sessions: {} });
const save = (state) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state, null, 1));
};
const label = (name, s, auto = false) => [name, s.model, s.effort && `effort ${s.effort}`, s.write && (auto ? 'auto-write' : 'can edit files')].filter(Boolean).join(' / ');
const usage = 'usage: node mognet.mjs ask [--new] [--full] [--auto|--write|--read-only] [--to claude|codex|agy|local] [--model <name>] "<prompt>"';

// Decides whether the agent may edit files on this turn, asking the user only when needed.
export async function resolveWrite({ name, prompt, s, options = {}, auto = false, cwdRisks = risks(s.cwd), confirm }) {
  if (name === 'local') {
    if (options.write) throw new Error('the local model cannot edit files');
    return false;
  }
  if (options.readOnly) return false;
  if (s.write) return true;
  if (auto) return true;
  if (!options.write && !wantsWrite(prompt)) return false;
  const found = [...cwdRisks];
  // Seen on this PC: Codex's Windows sandbox does not keep its writes inside the folder.
  if (name === 'codex') found.push('Codex can also write outside this folder');
  const warning = found.length ? ` Note: ${found.join('; ')}.` : '';
  const allowed = (options.write && !found.some((f) => !f.startsWith('Codex'))) || Boolean(await confirm?.(`Let ${name} edit files in ${s.cwd}?${warning} [y/N] `));
  if (!allowed && options.write) throw new Error(`nothing sent: writing was not allowed.${warning}`);
  if (!allowed) console.error(confirm ? '[read-only: the files stay as they are]' : '[read-only: add --write to let it edit files]');
  return allowed;
}

// One turn: the open conversation goes on; with none, or with --new, the router chooses.
// `confirm` asks the user a yes/no question; without it nobody can be asked.
async function turn(prompt, options = {}, confirm) {
  const state = options.new ? { sessions: {} } : load();
  const auto = options.readOnly ? false : Boolean(options.auto ?? state.auto);
  let name = options.to ?? state.current;
  let picked = {};
  if (!name) {
    picked = await route(prompt);
    name = picked.to;
    // The local model cannot edit files; a private request stays there all the same.
    if (name === 'local' && (options.write || (auto && wantsWrite(prompt))) && picked.reason !== 'rule: private words') {
      name = 'claude';
      picked = { reason: 'writing needs an agent' };
    }
    console.error(`[router: ${label(name, picked, auto)} - ${picked.reason}]`);
  }
  if (!Object.hasOwn(agents, name)) throw new Error(usage);
  // A copy: a failed turn must not change the saved conversation.
  const s = { cwd: process.cwd(), model: picked.model, effort: picked.effort, ...state.sessions[name] };
  if (options.model) s.model = options.model;
  if (options.full) s.full = true;
  if (options.readOnly) s.write = false;
  // Writing is asked for once per conversation, before the model is called, unless auto mode is on.
  s.write = await resolveWrite({ name, prompt, s, options, auto, confirm });
  if (s.id && name !== 'local') {
    const spare = await left(name, name === 'agy' ? (s.model?.startsWith('claude') ? 'Claude' : 'Gemini') : '');
    if (spare !== null && spare < 20) console.error(`[${name} has ${spare}% left: "new" would send the next task elsewhere]`);
    if (s.last && (await isNewTask(`${s.first}\n${s.last}`, prompt))) console.error('[this looks like a new task: "new" starts clean, and costs less]');
  }
  const answer = await agents[name](prompt, s);
  s.first ??= prompt.slice(0, 1000);
  s.last = prompt.slice(0, 1000);
  state.current = name;
  state.auto = auto;
  state.sessions[name] = s;
  save(state);
  console.log(answer);
  console.error(`\n[${label(name, s, auto)}]`);
}

export function parse(argv) {
  const options = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--to' || argv[i] === '--model') options[argv[i].slice(2)] = argv[++i];
    else if (['--new', '--full', '--write', '--auto'].includes(argv[i])) options[argv[i].slice(2)] = true;
    else if (argv[i] === '--read-only') options.readOnly = true;
    else words.push(argv[i]);
  }
  return { options, prompt: words.join(' ') };
}

export async function ask(argv) {
  const { options, prompt } = parse(argv);
  if (!prompt) throw new Error(usage);
  await turn(prompt, options, process.stdin.isTTY ? confirmOnce : undefined);
}

const yes = (answer) => /^(y|yes|s|si|sì)$/i.test(answer.trim());

async function confirmOnce(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise((done) => terminal.question(question, done));
  terminal.close();
  return yes(answer);
}

// Allows or forbids writing in the open conversation.
function setWrite(value) {
  const state = load();
  const s = state.sessions[state.current];
  if (!s || state.current === 'local') return console.error('no open conversation that can edit files');
  s.write = value;
  if (!value) state.auto = false;
  save(state);
  console.error(`[${label(state.current, s, state.auto)}${value ? '' : ' / read-only'}]`);
}

// Toggles opt-in auto mode: normal routing/sticky sessions, file edits allowed without prompting.
export function setAuto(value) {
  const state = load();
  state.auto = Boolean(value);
  for (const [name, s] of Object.entries(state.sessions)) {
    if (name !== 'local') s.write = state.auto;
  }
  save(state);
  const current = state.sessions[state.current];
  console.error(`[auto mode: ${state.auto ? 'on' : 'off'}${current ? ` / ${label(state.current, current, state.auto)}` : ''}]`);
}

// Interactive loop: type, read, type again. /new, /to <name> [prompt], /write on|off, /auto on|off, /exit.
export async function chat(argv = []) {
  const { options } = parse(argv);
  if (options.auto) setAuto(true);
  const lines = createInterface({ input: process.stdin, output: process.stderr, prompt: '> ' });
  console.error('/new starts over, /to <claude|codex|agy|local> <prompt> forces a destination, /write on|off, /auto on|off, /exit leaves.');
  let closed = false;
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
      else if (first === '/new') reset();
      else if (first === '/write') setWrite(rest[0] !== 'off');
      else if (first === '/auto') setAuto(rest[0] !== 'off');
      else if (first === '/to') await turn(rest.slice(1).join(' '), { to: rest[0] }, confirm);
      else if (first) await turn(next.value.trim(), {}, confirm);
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
  const { current, auto, sessions } = load();
  if (auto) console.log('auto mode: on');
  if (!Object.keys(sessions).length) return console.log('no open conversation');
  const open = { claude: 'claude --resume', codex: 'codex.cmd resume', agy: 'agy.cmd --conversation' };
  for (const [name, s] of Object.entries(sessions)) {
    console.log(`${name === current ? '*' : ' '} ${label(name, s, auto)}  in ${s.cwd}${open[name] ? `\n    open it: ${open[name]} ${s.id}` : ''}`);
  }
}

export function reset() {
  save({ sessions: {} });
  console.log('conversations forgotten');
}
