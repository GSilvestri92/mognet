// The Cartographer KB for headless agents: reading and writing pages. `cartographer connect` writes the entry read here.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson } from './config.mjs';

// Listed one by one. Left out on purpose: deleting and moving, secrets, and artifacts, which are code that
// agents run. concept_batch is out too, because one of its operations deletes pages.
export const TOOLS = ['search', 'concept_read', 'index_get', 'graph_context', 'graph_neighbors', 'concept_list', 'atlas_overview', 'artifact_read', 'kb_guide',
  'concept_new', 'concept_write', 'concept_patch', 'index_patch', 'log_append'];

const url = () => readJson(join(homedir(), '.gemini', 'config', 'mcp_config.json'), {})?.mcpServers?.cartographer?.url ?? null;

// Claude: only this server besides its reading tools; the model decides when to use it.
export function claudeKb() {
  const server = url();
  if (!server) return [];
  return ['--mcp-config', JSON.stringify({ mcpServers: { cartographer: { type: 'http', url: server } } }),
    '--allowedTools', TOOLS.map((t) => `mcp__cartographer__${t}`).join(',')];
}

// Codex: headless mode rejects approval requests, so the listed tools are approved for this call.
export const codexKb = () => (url() ? TOOLS.map((t) => ` -c mcp_servers.cartographer.tools.${t}.approval_mode=approve`).join('') : '');

// agy: plan mode would refuse KB writes, so local files and commands are denied by rule instead. Without
// that rule headless agy writes anywhere without asking. To write, `--sandbox` turns every write that is not
// allowed into a refusal, and only `folder` is allowed. The grant lasts for the call and is never saved.
export const agyGrant = (folder) => [...(folder ? ['--sandbox'] : []), '--settings', JSON.stringify({
  permissions: {
    allow: [...(url() ? TOOLS.map((t) => `mcp(cartographer/${t})`) : []), ...(folder ? [`write_file(${folder})`] : [])],
    deny: folder ? ['command(*)'] : ['write_file(*)', 'command(*)'],
  },
})];
