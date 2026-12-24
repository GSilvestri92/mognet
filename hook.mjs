// Claude Code UserPromptSubmit hook: warns about low quota and large contexts. It never blocks or slows a prompt.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(homedir(), '.mognet');
const RESERVE = 20; // percent
const LARGE = 150000; // tokens of context; warned again every time it grows by as much
const read = (file, fallback) => { try { return JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch { return fallback; } };
const write = (file, value) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), JSON.stringify(value)); };

// Context of the last model call, from the end of the session transcript.
function contextSize(path) {
  if (!path || !existsSync(path)) return 0;
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  const buffer = Buffer.alloc(Math.min(size, 400000));
  readSync(fd, buffer, 0, buffer.length, size - buffer.length);
  closeSync(fd);
  for (const line of buffer.toString('utf8').split('\n').reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const u = !entry.isSidechain && entry.message?.usage;
    if (u) return u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
  }
  return 0;
}

async function refresh() {
  const { left } = await import('./route.mjs');
  for (const who of ['claude', 'codex', 'agy']) await left(who);
}

function main(input) {
  const messages = [];
  let context = '';
  const cache = read('quota.json', {});
  // Reading the quota takes seconds: it happens in the background, for the next prompt.
  if (!cache.claude || Date.now() - cache.claude.at > 600000) {
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } }).unref();
  }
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
  const size = contextSize(input.transcript_path);
  const step = Math.floor(size / LARGE);
  const warned = read('warned.json', {});
  if (step > (warned[input.session_id] ?? 0)) {
    messages.push(`This conversation holds ${Math.round(size / 1000)}k tokens, read again at every step. If this is a new task, /clear first.`);
    write('warned.json', { ...warned, [input.session_id]: step });
  }
  if (!messages.length) return;
  console.log(JSON.stringify({
    systemMessage: messages.join(' '),
    ...(context && { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }),
  }));
}

// A hook must never stand in the way of a prompt: every failure is silent.
try {
  if (process.argv[2] === '--refresh') await refresh();
  // Mognet's own calls, and MOGNET_HOOK=off, are left alone.
  else if (!process.env.MOGNET_CHILD && process.env.MOGNET_HOOK !== 'off') main(JSON.parse(readFileSync(0, 'utf8')));
} catch {}
