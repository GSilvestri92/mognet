// One Codex turn that stops for approval, through `codex app-server`: JSON lines on stdin and stdout.
// `codex exec` cannot do this: it refuses whatever would need an answer.
import { spawn } from 'node:child_process';
import { codexActivity } from '../activity.mjs';
import { ask, question } from './approve.mjs';
import { codexKb } from '../kb.mjs';
import { killTree, readEvents } from './process.mjs';

async function startTurn(prompt, s, call, send) {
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
}

function approvals(s, { approve, signal, onProgress, send }) {
  const changes = new Map(); // requests refer to a file change by its item id
  let asked = Promise.resolve(); // one approval window at a time

  async function decide(m) {
    const q = question(m, changes.get(m.params.itemId), s.cwd);
    if (!q || (q.key && s.allowed?.includes(q.key))) return 'accept';
    if (signal.aborted) return 'decline';
    onProgress?.('Waiting for your approval');
    const reply = await approve({ ...q, folder: s.cwd }, { signal });
    if (!signal.aborted) onProgress?.('Approval answered');
    if (reply === 'always' && q.key) s.allowed = [...(s.allowed ?? []), q.key].slice(-50);
    return reply === 'once' || reply === 'always' ? 'accept' : 'decline';
  }

  function request(m) {
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(m.method)) {
      asked = asked.then(() => decide(m)).catch(() => 'decline').then((decision) => send({ id: m.id, result: { decision } }));
    } else if (m.method === 'mcpServer/elicitation/request') send({ id: m.id, result: { action: 'decline', content: null, _meta: null } });
    else send({ id: m.id, error: { code: -32601, message: 'not supported by mognet' } });
  }

  return { changes, request };
}

// Keep protocol state separate from process lifetime and shutdown.
function conversation(child, prompt, s, { signal, approve, onProgress }, finish) {
  const waiting = new Map();
  let requestId = 0;
  let answer;
  const send = (m) => { if (!signal.aborted) child.stdin.write(JSON.stringify(m) + '\n'); };
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++requestId;
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });

  const { changes, request } = approvals(s, { approve, signal, onProgress, send });

  function receive(m) {
    if (!signal.aborted && ['item/started', 'item/completed'].includes(m.method)) {
      const action = codexActivity(m.params?.item);
      if (action) onProgress?.(m.method === 'item/started' ? action : `Completed: ${action.toLowerCase()}`);
    }
    if (m.method && m.id !== undefined) return request(m);
    if (m.id !== undefined) {
      const pending = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) pending?.reject(new Error(m.error.message));
      else pending?.resolve(m.result);
      return;
    }
    // Subagent changes still need approval, but their messages are not our answer.
    const { item, threadId } = m.params ?? {};
    if (m.method === 'item/started' && item?.type === 'fileChange') changes.set(item.id, item);
    if (threadId && s.id && threadId !== s.id) return;
    if (m.method === 'item/completed' && item?.type === 'agentMessage') answer = item.text;
    if (m.method === 'turn/completed' && m.params?.turn) {
      const { status, error } = m.params.turn;
      if (status !== 'completed') finish({ error: new Error(error?.message ?? `turn ${status}`) });
      else finish(answer?.trim() ? { answer } : { error: new Error('no answer from codex') });
    }
  }

  const flush = readEvents(child.stdout, receive);
  startTurn(prompt, s, call, send).catch((error) => finish({ error }));
  return flush;
}

export function codexAsking(prompt, s, { timeout = 900000, approve = ask, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(`codex app-server${codexKb()}`, [], { cwd: s.cwd, shell: true, windowsHide: true, env: { ...process.env, MOGNET_CHILD: '1' } });
    const window = new AbortController();
    let err = '';
    let result; // set once: what the promise settles with when Codex has closed
    let closing;

    const settle = () => (result.error ? reject(result.error) : resolve(result.answer));
    const timer = setTimeout(() => {
      finish({ error: new Error(`agent timed out after ${Math.round(timeout / 60000)} minutes`) });
      clearTimeout(closing);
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
    child.stdin.on('error', () => {}); // An early exit closes the pipe. The close event reports it.
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    const flush = conversation(child, prompt, s, { signal: window.signal, approve, onProgress }, finish);
    child.on('error', (error) => { finish({ error }); clearTimeout(closing); settle(); });
    child.on('close', (code) => {
      flush();
      finish({ error: new Error(err.trim() || `codex app-server closed (exit ${code})`) });
      clearTimeout(closing);
      settle();
    });
  });
}
