// One Codex turn that stops for approval, through `codex app-server`: JSON lines on stdin and stdout.
// `codex exec` cannot do this: it refuses whatever would need an answer.
import { execFileSync, spawn } from 'node:child_process';
import { codexActivity } from './activity.mjs';
import { ask, question } from './approve.mjs';
import { codexKb } from './kb.mjs';

// Killing cmd.exe or the agent alone leaves what it started running.
export function killTree(child) {
  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      return;
    } catch { /* fall back to killing the shell */ }
  }
  child.kill('SIGKILL');
}

export function codexAsking(prompt, s, { timeout = 900000, approve = ask, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(`codex app-server${codexKb()}`, [], { cwd: s.cwd, shell: true, windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } });
    const window = new AbortController();
    const waiting = new Map();
    const changes = new Map(); // file changes by item id: a request names only the item
    let asked = Promise.resolve(); // one window at a time
    let last = 0;
    let buffer = '';
    let err = '';
    let answer;
    let result; // set once: what the promise settles with when Codex has closed
    let closing;

    const settle = () => (result.error ? reject(result.error) : resolve(result.answer));
    const timer = setTimeout(() => {
      finish({ error: new Error(`agent timed out after ${Math.round(timeout / 60000)} minutes`) });
      killTree(child);
      settle();
    }, timeout);
    function finish(value) {
      if (result) return;
      result = value;
      clearTimeout(timer);
      window.abort();
      child.stdin.end();
      // It saves the conversation while closing.
      closing = setTimeout(() => { killTree(child); settle(); }, 10000);
    }
    const send = (m) => { if (!result) child.stdin.write(JSON.stringify(m) + '\n'); };
    const call = (method, params) => new Promise((ok, no) => {
      waiting.set(++last, { ok, no });
      send({ id: last, method, params });
    });

    async function decide(m) {
      const q = question(m, changes.get(m.params.itemId), s.cwd);
      if (!q || (q.key && s.allowed?.includes(q.key))) return 'accept';
      if (result) return 'decline';
      onProgress?.('Waiting for your approval');
      const reply = await approve({ ...q, folder: s.cwd }, { signal: window.signal });
      if (!result) onProgress?.('Approval answered');
      if (reply === 'always' && q.key) s.allowed = [...(s.allowed ?? []), q.key].slice(-50);
      return reply === 'once' || reply === 'always' ? 'accept' : 'decline';
    }

    function receive(m) {
      if (!result && ['item/started', 'item/completed'].includes(m.method)) {
        const action = codexActivity(m.params?.item);
        if (action) onProgress?.(m.method === 'item/started' ? action : `Completed: ${action.toLowerCase()}`);
      }
      if (m.method && m.id !== undefined) {
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(m.method)) {
          asked = asked.then(() => decide(m)).catch(() => 'decline').then((decision) => send({ id: m.id, result: { decision } }));
        } else if (m.method === 'mcpServer/elicitation/request') send({ id: m.id, result: { action: 'decline', content: null, _meta: null } });
        else send({ id: m.id, error: { code: -32601, message: 'not supported by mognet' } });
      } else if (m.id !== undefined) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) w?.no(new Error(m.error.message));
        else w?.ok(m.result);
      } else if (m.params?.threadId && s.id && m.params.threadId !== s.id) {
        // Another thread, such as a subagent's: its messages are not the answer. Its file changes still count.
        if (m.method === 'item/started' && m.params.item.type === 'fileChange') changes.set(m.params.item.id, m.params.item);
      } else if (m.method === 'item/started' && m.params.item.type === 'fileChange') changes.set(m.params.item.id, m.params.item);
      else if (m.method === 'item/completed' && m.params.item.type === 'agentMessage') answer = m.params.item.text;
      else if (m.method === 'turn/completed') {
        const { status, error } = m.params.turn;
        if (status !== 'completed') finish({ error: new Error(error?.message ?? `turn ${status}`) });
        else finish(answer?.trim() ? { answer } : { error: new Error('no answer from codex') });
      }
    }

    child.stdin.on('error', () => {}); // An early exit closes the pipe. The close event reports it.
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buffer += d;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        receive(m);
      }
    });
    child.on('error', (error) => { finish({ error }); clearTimeout(closing); settle(); });
    child.on('close', (code) => {
      finish({ error: new Error(err.trim() || `codex app-server closed (exit ${code})`) });
      clearTimeout(closing);
      settle();
    });

    (async () => {
      await call('initialize', { clientInfo: { name: 'mognet', title: null, version: '0.1.0' }, capabilities: null });
      send({ method: 'initialized' });
      // `untrusted` asks for every command: which ones reach the user is decided here.
      const options = { cwd: s.cwd, model: s.model, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' };
      const { thread } = s.id
        ? await call('thread/resume', { ...options, threadId: s.id, excludeTurns: true })
        : await call('thread/start', options);
      s.id = thread.id;
      s.asked = true; // the conversation remembers its approval policy
      await call('turn/start', { threadId: s.id, effort: s.effort, input: [{ type: 'text', text: prompt, text_elements: [] }] });
    })().catch((error) => finish({ error }));
  });
}
