// Mognet's only automatic part is its hook in Claude Code, Codex and Antigravity's CLI: on and off add and remove it. Nothing else in their files is touched.
import { existsSync, readFileSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onPath } from '../agents/installed.mjs';
import { readJson, settings, updateSettings, writeJson } from '../config.mjs';

const script = fileURLToPath(new URL('../../hook.mjs', import.meta.url)).replaceAll('\\', '/');
// `timeout` is in seconds. From Claude Code the hook may wait for another model's work, from Codex only for an answer.
const places = {
  claude: {
    label: 'Claude Code',
    file: join(homedir(), '.claude', 'settings.json'),
    entry: { type: 'command', command: `node "${script}"`, timeout: 2400 },
    next: 'new Claude Code sessions pick it up',
  },
  codex: {
    label: 'Codex',
    file: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json'),
    // The limit, in tokens, lets the last exchange through whole when the user returns to Codex: a longer text is
    // saved in a temporary file and cut.
    entry: { type: 'command', command: `node "${script}" codex`, timeout: 660, additionalContextLimit: 8000 },
    next: 'Codex skips it until you approve it: open codex, type /hooks and trust it',
  },
  agy: { label: 'Antigravity', next: 'new agy sessions pick it up' },
};
// In agy the hook is two plugins of its own, because no kind of plugin offers both events (hook.mjs says why it needs them).
const SPEC = 'https://agent-plugins.org/schemas/1.1.0';
const agyConfig = join(homedir(), '.gemini', 'config');
const about = { version: '1.0.0', description: 'Routes the prompts typed in agy. Remove it with: mognet off agy' };
const plugins = {
  mognet: {
    'plugin.json': { $schema: `${SPEC}/plugin.schema.json`, name: 'mognet', ...about },
    'hooks.json': { $schema: `${SPEC}/hooks.schema.json`, hooks: { UserPromptSubmit: [{ command: 'node', args: [script, 'agy'] }] } },
  },
  'mognet-answer': {
    'plugin.json': { name: 'mognet-answer', ...about },
    'hooks.json': { mognet: { PreInvocation: [{ type: 'command', command: `node "${script}" agy`, timeout: 660 }] } },
  },
};
function place(name) {
  if (!Object.hasOwn(places, name)) throw new Error('usage: node mognet.mjs on|off|status [claude|codex|agy]');
  return places[name];
}

// Mognet's hook is the one that runs this folder's hook.mjs, however node is named and whichever slashes are used.
const paths = [script, script.replaceAll('/', '\\')];
const ours = (h) => typeof h?.command === 'string' && paths.some((p) => h.command.includes(p));
const isOn = (list) => list.some((group) => Array.isArray(group?.hooks) && group.hooks.some(ours));

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const damaged = (file, why) => new Error(`${file} is damaged (${why}): fix it by hand, mognet left it as it is`);

// null when there is no file yet. The user's own settings are never overwritten with a guess.
function read(file) {
  if (!existsSync(file)) return null;
  let settings;
  try {
    settings = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw damaged(file, e.message);
  }
  const hooks = settings?.hooks;
  if (!isObject(settings) || (hooks !== undefined && !isObject(hooks)) || (hooks?.UserPromptSubmit !== undefined && !Array.isArray(hooks.UserPromptSubmit))) {
    throw damaged(file, 'not the expected shape');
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

// Both plugins are needed: the second one only acts on what the first has seen.
function agyState() {
  const names = Object.keys(plugins);
  const found = names.filter((name) => existsSync(join(agyConfig, 'plugins', name, 'hooks.json')));
  if (!found.length) return 'off';
  if (found.length < names.length) return 'incomplete: run `mognet on agy` again';
  const chosen = readJson(join(agyConfig, 'config.json'), {})?.plugins;
  return names.some((name) => chosen?.[name]?.enabled === false) ? 'installed, but disabled in agy\'s /plugin' : 'on';
}

function agyHook(action) {
  const folders = Object.entries(plugins).map(([name, files]) => [join(agyConfig, 'plugins', name), files]);
  // A folder with these names that mognet did not write is somebody else's.
  for (const [folder] of folders) {
    const description = readJson(join(folder, 'plugin.json'), null)?.description;
    if (existsSync(folder) && readdirSync(folder).length && description !== about.description) throw new Error(`${folder} is not mognet's: mognet left it as it is`);
  }
  for (const [folder, files] of folders) {
    for (const [file, content] of Object.entries(files)) {
      if (action === 'on') writeJson(join(folder, file), content, 2);
      else rmSync(join(folder, file), { force: true });
    }
    if (action === 'off' && existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder);
  }
}

export function hook(action, name = 'claude') {
  const { label, file, entry, next: after } = place(name);
  if (name === 'agy') {
    const was = agyState();
    if (action === 'off' && was === 'off') return console.log(`mognet is off in ${label}`);
    agyHook(action);
    return console.log(`mognet ${action}: ${action === 'off' ? `new ${label} sessions no longer use it` : after}`);
  }
  const settings = read(file);
  const list = settings?.hooks?.UserPromptSubmit ?? [];
  if (action !== 'on' && action !== 'off') return console.log(`mognet is ${isOn(list) ? 'on' : 'off'}`);
  if (action === 'off' && !isOn(list)) return console.log(`mognet is off${name === 'claude' ? '' : ` in ${label}`}`);
  // `on` replaces an older hook of mognet, so a changed command or timeout is applied.
  const next = without(list);
  if (action === 'on') next.push({ hooks: [entry] });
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
  console.log(`mognet ${action}: ${action === 'off' && name !== 'claude' ? `new ${label} sessions no longer use it` : after}`);
}

// One line for each harness, or for the one named. A damaged file does not hide the other's line.
export function status(name) {
  for (const { label, file } of name === undefined ? Object.values(places) : [place(name)]) {
    try {
      console.log(`${label}: ${!file ? agyState() : isOn(read(file)?.hooks?.UserPromptSubmit ?? []) ? 'on' : 'off'}`);
    } catch (e) {
      console.error(`${label}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

const WORK = {
  off: 'off',
  on: 'Codex, then agy: they may edit files and run commands in git repositories, and can also write outside them',
  ask: 'Codex only: it may edit files in git repositories, and a window asks you before it runs commands or changes files elsewhere',
};

// Standing consent, off by default: when Claude is short of quota, the hook lets Codex, or agy after it, do its work, files included.
// With `ask` only Codex, which stops for the user's yes before running commands.
export function work(mode) {
  if (mode !== undefined) {
    if (!Object.hasOwn(WORK, mode)) throw new Error('usage: node mognet.mjs work [on|ask|off]');
    if (mode === 'ask' && !['win32', 'darwin'].includes(process.platform) && !onPath('zenity')) throw new Error('nothing changed. The window that asks you needs zenity: install it first');
    // An older hook has a shorter timeout, after which Claude would start while the other agent is still writing.
    if (mode !== 'off' && isOn(read(places.claude.file)?.hooks?.UserPromptSubmit ?? [])) hook('on');
    updateSettings({ work: mode });
  }
  const saved = settings().work ?? 'off';
  console.log(`Work when Claude is short of quota: ${Object.hasOwn(WORK, saved) ? WORK[saved] : WORK.off}`);
}
