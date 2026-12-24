#!/usr/bin/env node
// Remaining quota and settings of the local agent tools, read only through their official CLIs.
import { claude, quota, run } from './quota.mjs';
import { hook } from './install.mjs';
import { ask, chat, preview, reset, session } from './chat.mjs';

const OLLAMA = 'http://127.0.0.1:11434';
async function showQuota() {
  const results = await Promise.all(Object.entries(quota).map(([who, read]) =>
    // The command's own stderr says why; e.message only says that it failed.
    read().catch((e) => [row(who, `not readable: ${String(e.stderr || e.message).trim().split('\n')[0]}`, null)])));
  for (const r of results.flat()) {
    const left = r.left === null ? '' : `${String(r.left).padStart(3)}% left`;
    console.log(`${r.who.padEnd(7)} ${left.padEnd(10)} ${r.window}${r.reset ? `  (resets ${r.reset})` : ''}`);
  }
}

function userEnv(name) {
  if (process.platform !== 'win32') return process.env[name];
  try { return run(`reg query HKCU\\Environment /v ${name}`).split(/REG_\w+/)[1]?.trim(); } catch { return undefined; }
}

async function doctor() {
  const check = (ok, text, fix) => console.log(`${ok ? 'ok  ' : 'WARN'} ${text}${ok || !fix ? '' : `\n       -> ${fix}`}`);
  const attempt = (text, fix, test) => { try { check(test(), text, fix); } catch { check(false, text, fix); } };

  // A key in the environment makes a CLI bill the API instead of the subscription.
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    // Anthropic's own address is not a redirection: the Claude desktop app sets it.
    const set = [process.env[name], userEnv(name)].some((v) => v && !/^https:\/\/api\.anthropic\.com\/?$/.test(v));
    check(!set, `${name} not set`, `remove ${name}, or usage may be billed or redirected`);
  }
  attempt('Claude Code logged in with a subscription', 'claude auth login', () => JSON.parse(run(`${claude} auth status`)).authMethod === 'claude.ai');
  attempt('Codex logged in with ChatGPT', 'codex.cmd login', () => run('codex login status 2>&1').includes('ChatGPT'));
  attempt('agy logged in', 'run `agy.cmd usage` to see why; if it asks for it, agy.cmd login',() => run('agy.cmd models').includes('gemini'));

  const context = Number(userEnv('OLLAMA_CONTEXT_LENGTH') ?? 0);
  check(context >= 64000, `Ollama context length ${context || 'default (4k on a 16 GB GPU)'}`, 'node mognet.mjs context 65536');
  try {
    const { models } = await (await fetch(`${OLLAMA}/api/ps`)).json();
    check(true, `Ollama running, loaded: ${models.map((m) => `${m.name} (ctx ${m.context_length})`).join(', ') || 'nothing'}`);
  } catch {
    check(false, 'Ollama running', 'start the Ollama app');
  }
  console.log('\nCheck by hand, no CLI reports them: Claude "extra usage", ChatGPT credits and auto top-up, agy "Use AI Credits". Keep them off.');
}

function setContext(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 4096 || n > 262144) throw new Error('context must be an integer between 4096 and 262144');
  if (process.platform !== 'win32') throw new Error('only Windows is supported');
  run(`setx OLLAMA_CONTEXT_LENGTH ${n}`);
  console.log(`OLLAMA_CONTEXT_LENGTH=${n} saved. Quit Ollama from the tray and start it again.`);
}

const [command = 'quota', arg] = process.argv.slice(2);
const commands = { quota: showQuota, doctor, context: () => setContext(arg), ask: () => ask(process.argv.slice(3)), session, new: reset, chat: () => chat(process.argv.slice(3)), on: () => hook('on'), off: () => hook('off'), status: () => hook(), route: () => preview(process.argv.slice(3).join(' ')) };
if (!commands[command]) {
  console.error('usage: node mognet.mjs [quota | doctor | context <tokens> | chat [--auto] | ask ... | route "<prompt>" | session | new | on | off | status]');
  process.exit(2);
}
try {
  await commands[command]();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
