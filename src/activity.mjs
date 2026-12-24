import { randomUUID } from 'node:crypto';
import { readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR, folderKey, readJson, writeJson } from './config.mjs';

// The same folder may be reached through a link: the program that calls the hook and the terminal may name it differently.
export function realFolder(cwd) {
  try { return folderKey(realpathSync.native(cwd)); } catch { return folderKey(cwd); }
}

const directory = join(STATE_DIR, 'activity');
const heartbeat = 5000;
const expires = 30000;
const identifier = (value) => typeof value === 'string' && /^[\w.:-]{1,100}$/.test(value) ? value : '';
const elapsed = (ms) => `${Math.floor(ms / 1000)}s`;

export function activityRecords(cwd) {
  let names;
  try { names = readdirSync(directory); } catch { return []; }
  const active = [];
  for (const name of names) {
    if (!/^[\da-f-]{36}\.json(?:\.\d+\.tmp)?$/.test(name)) continue;
    const file = join(directory, name);
    try {
      if (Date.now() - statSync(file).mtimeMs > expires) rmSync(file, { force: true });
      else if (cwd && name.endsWith('.json')) {
        const record = readJson(file, null);
        if (record?.cwd !== cwd || !Array.isArray(record.events) || !record.events.length) continue;
        if (record.events.every((event) => Number.isInteger(event?.sequence) && typeof event.action === 'string')) {
          active.push([name, record]);
        }
      }
    } catch { /* a concurrent process can replace or remove the file */ }
  }
  return active;
}

// Only activity labels go into the local snapshots, alongside the folder and model.
export async function withActivity(name, session, { terminal = false, ...options }, run) {
  activityRecords(); // remove stale files without loading other turns
  const file = join(directory, `${randomUUID()}.json`);
  const label = [name, identifier(session.model), identifier(session.effort)].filter(Boolean).join(' / ');
  const started = Date.now();
  const record = { cwd: realFolder(session.cwd), label, events: [] };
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
