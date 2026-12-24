// Optional: a Cartographer KB (https://github.com/BeppeTemp/cartographer) for the cloud agents. Off until `kb read` or `kb write`.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { STATE_DIR, readJson, writeJson } from './config.mjs';

const settings = join(STATE_DIR, 'config.json');
// `cartographer connect` writes this entry.
const url = () => readJson(join(homedir(), '.gemini', 'config', 'mcp_config.json'), {})?.mcpServers?.cartographer?.url ?? null;

const READ = ['search', 'concept_read', 'index_get', 'graph_context', 'graph_neighbors', 'concept_list', 'atlas_overview', 'artifact_read', 'kb_guide'];
// Listed one by one. Left out on purpose: deleting and moving, secrets, and artifacts, which are code that
// agents run. concept_batch is out too, because one of its operations deletes pages.
const WRITE = ['concept_new', 'concept_write', 'concept_patch', 'index_patch', 'log_append'];
const TOOLS = { off: [], read: READ, write: [...READ, ...WRITE] };

const chosen = () => {
  const mode = readJson(settings, {})?.kb;
  return Object.hasOwn(TOOLS, mode ?? '') ? mode : 'off';
};
// The tools granted now: none without a connected Cartographer, whatever was chosen.
export const kbTools = () => (url() ? TOOLS[chosen()] : []);

export function kb(mode) {
  if (mode !== undefined) {
    if (!Object.hasOwn(TOOLS, mode)) throw new Error('usage: node mognet.mjs kb [off|read|write]');
    if (mode !== 'off' && !url()) throw new Error('Cartographer is not connected: run `cartographer connect --agents codex,antigravity` first');
    writeJson(settings, { ...readJson(settings, {}), kb: mode });
  }
  console.log(`Cartographer KB: ${chosen()}${chosen() !== 'off' && !url() ? ' (not connected, so nothing is granted)' : ''}`);
}

// Claude: only this server besides its reading tools; the model decides when to use it.
export function claudeKb() {
  const tools = kbTools();
  if (!tools.length) return [];
  return ['--mcp-config', JSON.stringify({ mcpServers: { cartographer: { type: 'http', url: url() } } }),
    '--allowedTools', tools.map((t) => `mcp__cartographer__${t}`).join(',')];
}

// Codex: headless mode rejects approval requests, so the listed tools are approved for this call.
export const codexKb = () => kbTools().map((t) => ` -c mcp_servers.cartographer.tools.${t}.approval_mode=approve`).join('');

// agy: plan mode would refuse KB writes, so local files and commands are denied by rule instead. Without
// that rule headless agy writes anywhere without asking. To write, `--sandbox` turns every write that is not
// allowed into a refusal, and only `folder` is allowed. The grant lasts for the call and is never saved.
// `commands` lets it run them too, which can write anywhere. No rule keeps out only
// `git push`: agy compares a denied command whole, so any other arguments pass.
export const agyGrant = (folder, commands = false) => [...(folder ? ['--sandbox'] : []), '--settings', JSON.stringify({
  permissions: {
    allow: [...kbTools().map((t) => `mcp(cartographer/${t})`), ...(folder ? [`write_file(${folder})`] : []), ...(folder && commands ? ['command(*)'] : [])],
    deny: folder ? (commands ? [] : ['command(*)']) : ['write_file(*)', 'command(*)'],
  },
})];
