#!/usr/bin/env node
// Remaining quota and settings of the local agent tools, read only through their official CLIs.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OLLAMA, typed } from './src/config.mjs';
import { AGENTS, chooseDefault, defaultAgent, installed, NONE } from './src/agents/installed.mjs';
import { quota, run } from './src/agents/quota.mjs';
import { hook, status, work } from './src/hooks/install.mjs';
import { kb } from './src/kb.mjs';
import { model, modelFor, problem } from './src/models.mjs';
import { ask, chat, preview, reset, session } from './src/cli/chat.mjs';
import { watch } from './src/cli/watch.mjs';

const firstLine = (text) => String(text ?? '').trim().split(/\r?\n/)[0];

// A vendor that cannot be read says why on its own line; the others still show their rows.
async function showQuota() {
  const results = await Promise.all(Object.entries(quota).map(([who, read]) => !installed(who)
    ? [{ who, window: 'not installed', left: null, reset: '' }]
    // The command's own stderr says why; e.message only says that it failed.
    : read().catch((e) => [{ who, window: `not readable: ${firstLine(e.stderr) || firstLine(e.message)}`, left: null, reset: '' }])));
  for (const r of results.flat()) {
    const left = r.left === null ? '' : `${String(r.left).padStart(3)}% left`;
    console.log(`${r.who.padEnd(7)} ${left.padEnd(10)} ${r.window}${r.reset ? `  (resets ${r.reset})` : ''}`);
  }
}

// What programs started from now on get: this shell may be older, or not the one that starts Ollama.
function userEnv(name) {
  const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    if (process.platform === 'darwin') return read('launchctl', 'getenv', name).trim() || process.env[name];
    if (process.platform !== 'win32') {
      // Ollama's installer makes it a system service, with an environment of its own.
      const service = name.startsWith('OLLAMA_') ? read('systemctl', 'show', 'ollama', '--property=Environment') : '';
      return new RegExp(`\\b${name}=([^\\s"]+)`).exec(service)?.[1] ?? process.env[name];
    }
    return read('reg', 'query', 'HKCU\\Environment', '/v', name).split(/REG_\w+/)[1]?.trim();
  } catch {
    return process.platform === 'win32' ? undefined : process.env[name];
  }
}

async function doctor() {
  const check = (ok, text, fix) => console.log(`${ok ? 'ok  ' : 'WARN'} ${text}${ok || !fix ? '' : `\n       -> ${fix}`}`);
  let ready = 0;
  const agent = async (name, text, fix, test) => {
    if (!installed(name)) return console.log(`-    ${AGENTS[name]} not installed: optional, one agent is enough`);
    const ok = await test().catch(() => false);
    if (ok) ready++;
    check(ok, text, fix);
  };

  // A key in the environment makes a CLI bill the API instead of the subscription.
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    // Anthropic's own address is not a redirection: the Claude desktop app sets it.
    const set = [process.env[name], userEnv(name)].some((v) => v && !/^https:\/\/api\.anthropic\.com\/?$/.test(v));
    check(!set, `${name} not set`, `remove ${name}, or usage may be billed or redirected`);
  }
  await agent('claude', 'Claude Code logged in with a subscription', 'claude auth login', async () => JSON.parse((await run('claude', ['auth', 'status'])).stdout).authMethod === 'claude.ai');
  // Codex may print its login status on stderr.
  await agent('codex', 'Codex logged in with ChatGPT', `${typed('codex')} login`, async () => {
    const { stdout, stderr } = await run('codex', ['login', 'status']);
    return `${stdout}${stderr}`.includes('ChatGPT');
  });
  await agent('agy', 'agy logged in', `run \`${typed('agy')} usage\` to see why; if it asks for it, ${typed('agy')} login`, async () => (await run('agy', ['models'])).stdout.includes('gemini'));

  const home = defaultAgent();
  check(ready > 0, ready ? `default destination: ${home}` : 'at least one agent ready', home ? 'log in to one of the agents above' : NONE);

  const context = Number(userEnv('OLLAMA_CONTEXT_LENGTH') ?? 0);
  check(context >= 64000, `Ollama context length ${context || 'default (4k on a 16 GB GPU)'}`, 'node mognet.mjs context 65536');
  try {
    const { models } = await (await fetch(`${OLLAMA}/api/ps`)).json();
    check(true, `Ollama running, loaded: ${models.map((m) => `${m.name} (ctx ${m.context_length})`).join(', ') || 'nothing'}`);
  } catch {
    check(false, 'Ollama running', 'start Ollama');
  }
  for (const role of ['decision', 'local']) {
    const name = modelFor(role);
    const why = name && await problem(role, name);
    check(!why, `${role} model: ${name ?? 'off'}`, why);
  }
  console.log('\nCheck by hand, no CLI reports them: Claude "extra usage", ChatGPT credits and auto top-up, agy "Use AI Credits". Keep them off.');
}

// Only a plain number of tokens in range reaches a system command.
export function contextLength(value) {
  const n = Number(value);
  if (!/^\d+$/.test(String(value ?? '')) || n < 4096 || n > 262144) throw new Error('context must be an integer between 4096 and 262144');
  return n;
}

function setContext(tokens) {
  const n = contextLength(tokens);
  const value = `OLLAMA_CONTEXT_LENGTH=${n}`;
  if (process.platform === 'win32') {
    execFileSync('setx', ['OLLAMA_CONTEXT_LENGTH', String(n)], { stdio: 'ignore', windowsHide: true });
    console.log(`${value} saved. Quit Ollama from the tray and start it again.`);
  } else if (process.platform === 'darwin') {
    execFileSync('launchctl', ['setenv', 'OLLAMA_CONTEXT_LENGTH', String(n)], { stdio: 'ignore' });
    console.log(`${value} set until the next restart of the Mac. Quit Ollama from the menu bar and start it again.`);
  } else {
    // It takes administrator rights, which mognet does not ask for.
    throw new Error(`nothing changed. Run "sudo systemctl edit ollama", add these two lines, then run "sudo systemctl restart ollama":\n[Service]\nEnvironment="${value}"\nIf you start Ollama by hand: ${value} ollama serve`);
  }
}

// Each takes the words after the command.
const commands = {
  quota: showQuota,
  doctor,
  context: (args) => setContext(args[0]),
  ask,
  chat,
  route: (args) => preview(args.join(' ')),
  session,
  watch,
  new: reset,
  on: (args) => hook('on', args[0] ?? defaultAgent() ?? undefined),
  off: (args) => hook('off', args[0] ?? defaultAgent() ?? undefined),
  status: (args) => status(args[0]),
  default: (args) => chooseDefault(args[0]),
  model: (args) => model(args[0], args[1]),
  kb: (args) => kb(args[0]),
  work: (args) => work(args[0]),
};

async function main([command = 'quota', ...args]) {
  // Own keys only: `constructor` or `toString` are not commands.
  if (!Object.hasOwn(commands, command)) {
    console.error('usage: node mognet.mjs [quota | doctor | context <tokens> | chat [--auto|--read-only] | ask ... | route "<prompt>" | session | watch | new | on|off|status [claude|codex|agy] | default [claude|codex|agy] | model [decision <name> | local <name>|off] | kb [off|read|write] | work [on|ask|off]]');
    process.exit(2);
  }
  try {
    await commands[command](args);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

// Run as a program, also through the link that `npm link` makes; a test that imports this file only gets the exports.
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const isMain = import.meta.main ?? (Boolean(process.argv[1]) && same(realpathSync(fileURLToPath(import.meta.url)), realpathSync(process.argv[1])));
if (isMain) await main(process.argv.slice(2));
