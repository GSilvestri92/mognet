// Mognet's only automatic part is its Claude Code hook: on and off add and remove it. Nothing else in the settings is touched.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = join(homedir(), '.claude', 'settings.json');
const script = fileURLToPath(new URL('./hook.mjs', import.meta.url)).replaceAll('\\', '/');
const command = `node "${script}"`;

export function hook(action) {
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const list = settings.hooks?.UserPromptSubmit ?? [];
  const others = list.filter((group) => !group.hooks.some((h) => h.command === command));
  if (action !== 'on' && action !== 'off') return console.log(`mognet is ${others.length < list.length ? 'on' : 'off'}`);
  settings.hooks ??= {};
  settings.hooks.UserPromptSubmit = action === 'on' ? [...others, { hooks: [{ type: 'command', command, timeout: 10 }] }] : others;
  if (!settings.hooks.UserPromptSubmit.length) delete settings.hooks.UserPromptSubmit;
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  console.log(`mognet ${action}: new Claude Code sessions pick it up`);
}
