import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { codexAsking, killTree } from './codex.mjs';
import { bin, OLLAMA } from './config.mjs';
import { agyGrant, claudeKb, codexKb } from './kb.mjs';
import { assertLocal, modelFor } from './models.mjs';

// Model names and session ids reach a shell for Codex: nothing else than these characters.
const modelOrId = (value) => {
  if (!/^[\w.:-]+$/.test(value)) throw new Error(`unexpected characters in "${value}"`);
  return value;
};

function run(command, args, { cwd, input = '', shell = false, timeout = 900000 }) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const child = spawn(command, args, { cwd, shell, env: { ...process.env, MOGNET_CHILD: '1' } });
    const timer = setTimeout(() => {
      // What it had printed names the conversation, which can then be resumed.
      reject(Object.assign(new Error(`agent timed out after ${Math.round(timeout / 60000)} minutes`), { out }));
      killTree(child);
    }, timeout);
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.stdin.on('error', () => {}); // An early exit closes the pipe. Report the child's error.
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error((err || out || `exit ${code}`).trim()), { out }));
    });
    child.stdin.end(input);
  });
}

// Rebuild attachments from disk for every request. Never save them in the transcript.
function attachFiles(messages, cwd) {
  let total = 0;
  return messages.map((message) => {
    if (message.role !== 'user') return message;
    let files = '';
    for (const name of new Set(message.content.match(/[\w./\\:-]+\.\w{1,8}/g))) {
      const path = resolve(cwd, name);
      if (!existsSync(path)) continue;
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      const limit = 'attached files exceed 150000 characters in total';
      if (stat.size > (150000 - total) * 4) throw new Error(limit);
      const content = readFileSync(path, 'utf8');
      if (content.includes('\0')) throw new Error(`cannot attach binary file: ${name}`);
      total += content.length;
      if (total > 150000) throw new Error(limit);
      files += `<file path="${name}">\n${content}\n</file>\n\n`;
    }
    return { role: 'user', content: files + message.content };
  });
}

export const agents = {
  async claude(prompt, s, { timeout } = {}) {
    const args = ['-p', '--output-format', 'json', '--permission-mode', s.write ? 'acceptEdits' : 'default'];
    // Without MCP servers and writing tools a call starts about 5 times smaller. --full brings them back.
    if (!s.full) args.push('--strict-mcp-config', '--tools', `Read,Glob,Grep,WebSearch,WebFetch${s.write ? ',Edit,Write' : ''}`,
      // Nobody can answer a permission request here: web tools that are not allowed in advance are refused.
      '--allowedTools', 'WebSearch,WebFetch', ...claudeKb());
    if (s.id) args.push('--resume', modelOrId(s.id));
    if (s.model) args.push('--model', modelOrId(s.model));
    const reply = JSON.parse(await run(bin('claude'), args, { cwd: s.cwd, input: prompt, timeout }));
    if (reply.is_error) throw new Error(reply.result);
    s.id = reply.session_id;
    s.model ??= Object.entries(reply.modelUsage ?? {}).sort((a, b) => b[1].outputTokens - a[1].outputTokens)[0]?.[0];
    return reply.result;
  },

  async codex(prompt, s, { timeout } = {}) {
    if (s.write && s.ask) return codexAsking(prompt, s, { timeout });
    const model = (s.model ? ` -c model=${modelOrId(s.model)}` : '') + (s.effort ? ` -c model_reasoning_effort=${modelOrId(s.effort)}` : '') + codexKb()
      // Set by a turn with approvals: here nobody could answer, and even reading would be refused.
      + (s.asked ? ' -c approval_policy=never' : '');
    const sandbox = s.write ? 'workspace-write' : 'read-only';
    const command = s.id
      ? `codex exec resume --json --skip-git-repo-check -c sandbox_mode=${sandbox}${model} ${modelOrId(s.id)} -`
      : `codex exec --json --skip-git-repo-check -s ${sandbox}${model} -`;
    const events = [];
    const read = (out = '') => {
      for (const line of out.split('\n')) {
        if (!line.trimStart().startsWith('{')) continue;
        try { events.push(JSON.parse(line)); } catch { continue; }
      }
      s.id ??= events.find((e) => e.type === 'thread.started')?.thread_id;
    };
    try {
      read(await run(command, [], { cwd: s.cwd, input: prompt, shell: true, timeout }));
    } catch (e) {
      read(e.out);
      throw e;
    }
    const answer = events.filter((e) => e.item?.type === 'agent_message').at(-1)?.item.text;
    if (!answer) throw new Error(events.find((e) => e.type === 'error')?.message ?? 'no answer from codex');
    return answer;
  },

  async agy(prompt, s, { timeout } = {}) {
    const args = ['-p', prompt, '--output-format', 'json', ...agyGrant(s.write ? s.cwd : null, s.commands)];
    // Work on files must stop with this process, not go on in agy's shared server.
    if (s.commands) args.push('--no-server');
    if (s.id) args.push('--conversation', modelOrId(s.id));
    if (s.model) args.push('--model', modelOrId(s.model));
    if (s.effort) args.push('--effort', modelOrId(s.effort));
    const reply = JSON.parse(await run(bin('agy'), args, { cwd: s.cwd, timeout }));
    s.id = reply.conversation_id ?? s.id;
    if (reply.status !== 'SUCCESS') throw new Error(reply.error ?? reply.status);
    if (!reply.response.trim()) throw new Error(`agy answered nothing; denied: ${(reply.denied_actions ?? []).map((a) => a.display_name).join(', ') || 'unknown'}`);
    return reply.response.trim();
  },

  async local(prompt, s) {
    const model = s.model ?? modelFor('local');
    if (!model) throw new Error('no local model: choose one with `mognet model local <name>`');
    assertLocal(model);
    const history = [...(s.messages ?? []), { role: 'user', content: prompt }];
    const messages = attachFiles(history, s.cwd);
    const signal = AbortSignal.timeout(600000);
    let reply;
    try {
      const res = await fetch(`${OLLAMA}/api/chat`, {
        method: 'POST', signal,
        body: JSON.stringify({ model, messages, stream: false, think: false, truncate: false, options: { num_ctx: 65536 } }),
      });
      reply = await res.json();
      if (!res.ok || reply.error) throw new Error(reply.error ?? res.status);
    } catch (e) {
      if (signal.aborted || e.name === 'TimeoutError') throw new Error('local model timed out after 10 minutes');
      throw e;
    }
    const answer = reply.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('no answer from local model');
    s.messages = [...history, { role: 'assistant', content: answer }];
    s.model = model;
    s.id = 'local';
    return answer;
  },
};

