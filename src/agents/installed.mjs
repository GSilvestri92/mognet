// Which of the three agents are on this computer, and which one gets what the router is unsure about. One is enough.
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { bin, settings, updateSettings } from '../config.mjs';

export const AGENTS = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }; // in order of preference
export const NONE = 'no agent found: install Claude Code, Codex or Antigravity (agy) and log in';

export function onPath(name) {
  const endings = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean).some((folder) => endings.some((ending) => {
    const file = join(folder, name + ending);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  }));
}

export const installed = (name) => bin(name) !== name || onPath(name);

// The user's choice, or the first one installed. null when there is none: the local model may still answer.
export function defaultAgent() {
  const chosen = settings().defaultAgent;
  const found = Object.keys(AGENTS).filter(installed);
  return found.includes(chosen) ? chosen : found[0] ?? null;
}

export function chooseDefault(name) {
  if (name !== undefined) {
    if (!Object.hasOwn(AGENTS, name)) throw new Error('usage: node mognet.mjs default [claude|codex|agy]');
    if (!installed(name)) throw new Error(`nothing changed. ${AGENTS[name]} is not installed`);
    updateSettings({ defaultAgent: name });
  }
  console.log(`Default destination: ${defaultAgent() ?? NONE}`);
}
