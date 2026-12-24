#!/usr/bin/env node
// Remaining quota and settings of the local agent tools, read only through their official CLIs.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OLLAMA, typed } from './src/config.mjs';
import { quota, run } from './src/agents/quota.mjs';
import { hook, status, work } from './src/hooks/install.mjs';
import { kb } from './src/kb.mjs';
import { model, modelFor, problem } from './src/models.mjs';
import { ask, chat, preview, reset, session } from './src/cli/chat.mjs';
import { watch } from './src/cli/watch.mjs';

const firstLine = (text) => String(text ?? '').trim().split(/\r?\n/)[0];

// A vendor that cannot be read says why on its own line; the others still show their rows.
async function showQuota() {
  const results = await Promise.all(Object.entries(quota).map(([who, read]) =>
    // The command's own stderr says why; e.message only says that it failed.
    read().catch((e) => [{ who, window: `not readable: ${firstLine(e.stderr) || firstLine(e.message)}`, left: null, reset: '' }])));
  for (const r of results.flat()) {
    const left = r.left === null ? '' : `${String(r.left).padStart(3)}% left`;
    console.log(`${r.who.padEnd(7)} ${left.padEnd(10)} ${r.window}${r.reset ? `  (resets ${r.reset})` : ''}`);
  }
}

function userEnv(name) {
  if (process.platform !== 'win32') return process.env[name];
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return out.split(/REG_\w+/)[1]?.trim();
  } catch {
    return undefined;
  }
}

async function doctor() {
  const check = (ok, text, fix) => console.log(`${ok ? 'ok  ' : 'WARN'} ${text}${ok || !fix ? '' : `\n       -> ${fix}`}`);
  const attempt = async (text, fix, test) => { try { check(await test(), text, fix); } catch { check(false, text, fix); } };

  // A key in the environment makes a CLI bill the API instead of the subscription.
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    // Anthropic's own address is not a redirection: the Claude desktop app sets it.
    const set = [process.env[name], userEnv(name)].some((v) => v && !/^https:\/\/api\.anthropic\.com\/?$/.test(v));
    check(!set, `${name} not set`, `remove ${name}, or usage may be billed or redirected`);
  }
  await attempt('Claude Code logged in with a subscription', 'claude auth login', async () => JSON.parse((await run('claude', ['auth', 'status'])).stdout).authMethod === 'claude.ai');
  // Codex may print its login status on stderr.
  await attempt('Codex logged in with ChatGPT', `${typed('codex')} login`, async () => {
    const { stdout, stderr } = await run('codex', ['login', 'status']);
    return `${stdout}${stderr}`.includes('ChatGPT');
  });
  await attempt('agy logged in', `run \`${typed('agy')} usage\` to see why; if it asks for it, ${typed('agy')} login`, async () => (await run('agy', ['models'])).stdout.includes('gemini'));

  const context = Number(userEnv('OLLAMA_CONTEXT_LENGTH') ?? 0);
  check(context >= 64000, `Ollama context length ${context || 'default (4k on a 16 GB GPU)'}`, 'node mognet.mjs context 65536');
  try {
    const { models } = await (await fetch(`${OLLAMA}/api/ps`)).json();
    check(true, `Ollama running, loaded: ${models.map((m) => `${m.name} (ctx ${m.context_length})`).join(', ') || 'nothing'}`);
  } catch {
    check(false, 'Ollama running', 'start the Ollama app');
  }
  for (const role of ['decision', 'local']) {
    const name = modelFor(role);
    const why = name && await problem(role, name);
    check(!why, `${role} model: ${name ?? 'off'}`, why);
  }
  console.log('\nCheck by hand, no CLI reports them: Claude "extra usage", ChatGPT credits and auto top-up, agy "Use AI Credits". Keep them off.');
}

// Only a plain number of tokens in range reaches setx.
export function contextLength(value) {
  const n = Number(value);
  if (!/^\d+$/.test(String(value ?? '')) || n < 4096 || n > 262144) throw new Error('context must be an integer between 4096 and 262144');
  return n;
}

function setContext(value) {
  const n = contextLength(value);
  if (process.platform !== 'win32') throw new Error('only Windows is supported');
  execFileSync('setx', ['OLLAMA_CONTEXT_LENGTH', String(n)], { stdio: 'ignore', windowsHide: true });
  console.log(`OLLAMA_CONTEXT_LENGTH=${n} saved. Quit Ollama from the tray and start it again.`);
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
  on: (args) => hook('on', args[0]),
  off: (args) => hook('off', args[0]),
  status: (args) => status(args[0]),
  model: (args) => model(args[0], args[1]),
  kb: (args) => kb(args[0]),
  work: (args) => work(args[0]),
};

async function main([command = 'quota', ...args]) {
  // Own keys only: `constructor` or `toString` are not commands.
  if (!Object.hasOwn(commands, command)) {
    console.error('usage: node mognet.mjs [quota | doctor | context <tokens> | chat [--auto|--read-only] | ask ... | route "<prompt>" | session | watch | new | on|off|status [claude|codex|agy] | model [decision <name> | local <name>|off] | kb [off|read|write] | work [on|ask|off]]');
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
