// Which Ollama models mognet uses: the one that decides where a request goes, and the one that answers locally.
import { DECISION_MODEL, LOCAL_MODEL, OLLAMA, STATE_DIR, readJson, writeJson } from './config.mjs';
import { join } from 'node:path';

const settings = join(STATE_DIR, 'config.json');
const ROLES = {
  decision: { key: 'decisionModel', standard: DECISION_MODEL, needs: 'decision', does: 'decides where a request goes' },
  local: { key: 'localModel', standard: LOCAL_MODEL, needs: 'completion', does: 'answers on this computer' },
};
// Ollama also serves models that run on its paid servers: private text would leave this computer.
const isCloud = (name) => /[:-]cloud$/i.test(name);

// The model chosen for a role. null: the user wants no local model.
export function modelFor(role) {
  const { key, standard } = ROLES[role];
  const chosen = readJson(settings, {})?.[key];
  if (role === 'local' && chosen === 'off') return null;
  return typeof chosen === 'string' && chosen ? chosen : standard;
}

export function assertLocal(name) {
  if (isCloud(name)) throw new Error(`${name} runs on Ollama's servers, not on this computer: choose another model`);
}

// Why this model cannot have this role, with the way out, or null when it can.
export async function problem(role, name) {
  let res;
  try {
    assertLocal(name);
    res = await fetch(`${OLLAMA}/api/show`, { method: 'POST', body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(10000) });
  } catch (e) {
    return isCloud(name) ? e.message : 'Ollama does not answer: start the Ollama app';
  }
  if (res.status === 404) return `${name} is not installed: ollama pull ${name}`;
  const model = await res.json().catch(() => ({}));
  if (!res.ok || model.error) return `Ollama cannot read ${name}: ${model.error ?? res.status}`;
  if (model.remote_host || model.remote_model) return `${name} runs on Ollama's servers, not on this computer: choose another model`;
  const { needs } = ROLES[role];
  if (model.capabilities?.includes(needs)) return null;
  return `${name} cannot be the ${role} model: \`ollama show ${name}\` does not list "${needs}" among its capabilities`;
}

export async function model(role, name) {
  if (role !== undefined) {
    if (!Object.hasOwn(ROLES, role) || (name === 'off' && role !== 'local')) throw new Error('usage: node mognet.mjs model [decision <name> | local <name>|off]');
    if (name !== undefined) {
      const why = name === 'off' ? null : await problem(role, name);
      if (why) throw new Error(`nothing changed. ${why}`);
      writeJson(settings, { ...readJson(settings, {}), [ROLES[role].key]: name });
    }
  }
  for (const [each, { does }] of Object.entries(ROLES)) console.log(`${each.padEnd(8)}  ${modelFor(each) ?? 'off'}  (${does})`);
}
