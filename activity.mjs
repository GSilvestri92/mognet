import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { STATE_DIR, readJson, writeJson } from './config.mjs';

const directory = join(STATE_DIR, 'activity');
const heartbeat = 5000;
const expires = 30000;
const folder = (cwd) => process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd);
const identifier = (value) => typeof value === 'string' && /^[\w.:-]{1,100}$/.test(value) ? value : '';
const elapsed = (ms) => `${Math.floor(ms / 1000)}s`;

function records() {
  let names;
  try { names = readdirSync(directory); } catch { return []; }
  const active = [];
  for (const name of names) {
    if (!/^[\da-f-]{36}\.json(?:\.\d+\.tmp)?$/.test(name)) continue;
    const file = join(directory, name);
    try {
      if (Date.now() - statSync(file).mtimeMs > expires) rmSync(file, { force: true });
      else if (name.endsWith('.json')) {
        const record = readJson(file, null);
        if (record?.events?.length) active.push([name, record]);
      }
    } catch { /* a concurrent process can replace or remove the file */ }
  }
  return active;
}

// Only activity labels go into the local snapshots, alongside the folder and model.
export async function withActivity(name, session, { terminal = false, ...options }, run) {
  records();
  const file = join(directory, `${randomUUID()}.json`);
  const label = [name, identifier(session.model), identifier(session.effort)].filter(Boolean).join(' / ');
  const started = Date.now();
  const record = { cwd: folder(session.cwd), label, events: [] };
  let sequence = 0;
  let finished = false;
  const save = () => {
    try { writeJson(file, record); } catch { /* activity is best effort */ }
  };
  const report = (action) => {
    if (finished || action === record.events.at(-1)?.action) return;
    const event = { sequence: ++sequence, time: elapsed(Date.now() - started), action };
    record.events.push(event);
    if (record.events.length > 20) record.events.shift();
    save();
    if (terminal) console.error(`[mognet: ${label} | ${event.time}] ${action}`);
  };
  report('Waiting for the model');
  const timer = setInterval(save, heartbeat);
  timer.unref();
  try {
    const answer = await run({ ...options, onProgress: report });
    record.finished = true;
    report('Finished');
    return answer;
  } catch (error) {
    record.finished = true;
    report('Stopped before answering');
    throw error;
  } finally {
    finished = true;
    clearInterval(timer);
  }
}

export async function watch(args) {
  if (args.length) throw new Error('usage: mognet watch');
  const cwd = folder(process.cwd());
  let seen = new Map();
  console.log('Watching mognet activity in this folder. Press Ctrl+C to stop.');
  const poll = () => {
    const current = new Map();
    for (const [id, record] of records()) {
      if (record.cwd !== cwd) continue;
      const previous = seen.get(id);
      const label = `[mognet: ${record.label} #${id.slice(0, 6)}`;
      for (const event of record.events) {
        if (event.sequence > (previous?.sequence ?? 0)) console.log(`${label} | ${event.time}] ${event.action}`);
      }
      current.set(id, { label, sequence: record.events.at(-1).sequence, finished: record.finished });
    }
    for (const [id, previous] of seen) {
      if (!current.has(id) && !previous.finished) console.log(`${previous.label}] Activity updates stopped`);
    }
    seen = current;
  };
  poll();
  await new Promise((done) => {
    const timer = setInterval(poll, 750);
    process.once('SIGINT', () => { clearInterval(timer); done(); });
  });
}

export const toolActivity = (name) => `Using ${identifier(name) || 'a tool'}`;

export function codexActivity(item) {
  switch (item?.type) {
    case 'command_execution':
    case 'commandExecution': return 'Running a command';
    case 'file_change':
    case 'fileChange': return 'Editing files';
    case 'mcp_tool_call':
    case 'mcpToolCall': return toolActivity(item.tool);
    case 'web_search':
    case 'webSearch': return 'Searching the web';
    case 'collab_tool_call':
    case 'collabAgentToolCall': return 'Coordinating agents';
    default: return undefined;
  }
}
