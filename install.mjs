// Mognet's only automatic part is its Claude Code hook: on and off add and remove it. Nothing else in the settings is touched.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_DIR, readJson, writeJson } from './config.mjs';

const file = join(homedir(), '.claude', 'settings.json');
const script = fileURLToPath(new URL('./hook.mjs', import.meta.url)).replaceAll('\\', '/');
const command = `node "${script}"`;
const TIMEOUT = 2400; // seconds: the hook may wait for another model's work

// Mognet's hook is the one that runs this folder's hook.mjs, however node is named and whichever slashes are used.
const paths = [script, script.replaceAll('/', '\\')];
const ours = (h) => typeof h?.command === 'string' && paths.some((p) => h.command.includes(p));
const isOn = (list) => list.some((group) => Array.isArray(group?.hooks) && group.hooks.some(ours));

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const damaged = (why) => new Error(`${file} is damaged (${why}): fix it by hand, mognet left it as it is`);

// null when there is no file yet. The user's own settings are never overwritten with a guess.
function read() {
  if (!existsSync(file)) return null;
  let settings;
  try {
    settings = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw damaged(e.message);
  }
  const hooks = settings?.hooks;
  if (!isObject(settings) || (hooks !== undefined && !isObject(hooks)) || (hooks?.UserPromptSubmit !== undefined && !Array.isArray(hooks.UserPromptSubmit))) {
    throw damaged('not the expected shape');
  }
  return settings;
}

// The groups without mognet's hook: the other hooks and properties of a group stay, a group left empty goes.
function without(list) {
  return list.flatMap((group) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some(ours)) return [group];
    const hooks = group.hooks.filter((h) => !ours(h));
    return hooks.length ? [{ ...group, hooks }] : [];
  });
}

export function hook(action) {
  const settings = read();
  const list = settings?.hooks?.UserPromptSubmit ?? [];
  if (action !== 'on' && action !== 'off') return console.log(`mognet is ${isOn(list) ? 'on' : 'off'}`);
  if (action === 'off' && !isOn(list)) return console.log('mognet is off');
  // `on` replaces an older hook of mognet, so a changed command or timeout is applied.
  const next = without(list);
  if (action === 'on') next.push({ hooks: [{ type: 'command', command, timeout: TIMEOUT }] });
  const result = settings ?? {};
  if (next.length) {
    result.hooks ??= {};
    result.hooks.UserPromptSubmit = next;
  } else {
    // Only `off` gets here, and only after emptying them: what mognet emptied, it removes.
    delete result.hooks.UserPromptSubmit;
    if (!Object.keys(result.hooks).length) delete result.hooks;
  }
  writeJson(file, result, 2);
  console.log(`mognet ${action}: new Claude Code sessions pick it up`);
}

// Standing consent, off by default: when Claude is short of quota, the hook lets Codex, or agy after it, do its work, files included.
export function work(mode) {
  const config = join(STATE_DIR, 'config.json');
  if (mode !== undefined) {
    if (mode !== 'off' && mode !== 'on') throw new Error('usage: node mognet.mjs work [on|off]');
    // An older hook has a shorter timeout, after which Claude would start while the other agent is still writing.
    if (mode === 'on' && isOn(read()?.hooks?.UserPromptSubmit ?? [])) hook('on');
    writeJson(config, { ...readJson(config, {}), work: mode });
  }
  const on = readJson(config, {})?.work === 'on';
  console.log(`Work when Claude is short of quota: ${on ? 'Codex, then agy: they may edit files and run commands in git repositories, and can also write outside them' : 'off'}`);
}
