// What differs between the programs whose prompts mognet's hook receives. hook.mjs handles events and delegate.mjs chooses who answers.
// Each one: `home`, its own agent, which keeps every prompt that no other destination clearly fits; `label`, its name
// in messages; `prefix`, what keeps a prompt there, when it is not the name of `home`; `ignore`, prompts never routed; `named`, optional, a prefix that sends a prompt to the agent it names; `work`, whether `mognet work on` applies; `quotaHint`, a note to the
// model when quota is low; `read(input, session)`, null to do nothing at all, else { attended: a person is typing,
// answered: this session is no longer at its first prompt, size: tokens of context, at: when the last call ended, if
// known, and with `named` exchange(): the home agent's last { prompt, answer, goal: the session's first request, if known }, undefined when there is none, null when it cannot be read }; and `write(result, seen)`,
// the output, where `seen` is what `read` returned. agy runs the hook twice for a prompt, as hook.mjs explains: `step(input)`
// says which of the two this is, and `write` finds it in `seen`. `group` in `seen`: the part of the home agent's quota that this session uses.
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { processes } from '../agents/process.mjs';
import { toAnsi } from './markdown.mjs';

const print = (value) => writeSync(1, JSON.stringify(value) + '\n');

// Claude Code and Codex take the same JSON. result: { block } or { messages, context }.
function write({ block, messages = [], context }) {
  if (block) return print({ decision: 'block', reason: block });
  if (!messages.length && !context) return;
  print({
    ...(messages.length && { systemMessage: messages.join(' ') }),
    ...(context && { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }),
  });
}

// What the end of a Claude Code transcript tells: whether Claude has answered yet, and the context of its last call.
function claudeTranscript(path) {
  if (!path || !existsSync(path)) return { answered: false, size: 0 };
  const { text, long } = ends(path, { limit: 400000 });
  for (const line of text.split('\n').reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    // Compacted since the last call, whose size no longer counts.
    if (entry?.subtype === 'compact_boundary') return { answered: true, size: entry.compactMetadata?.postTokens ?? 0 };
    const u = !entry?.isSidechain && entry?.message?.usage;
    if (u) return { answered: true, at: Date.parse(entry.timestamp), size: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) };
  }
  // A long transcript with no usage in its last part is not a new session.
  return { answered: long, size: 0 };
}

// Claude's last final answer and the request before it. Tool results, subagents and Claude Code's own texts are not requests.
function claudeExchange(path) {
  let prompt;
  let goal;
  let last = null;
  const { text, long } = ends(path);
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const { type, isMeta, isSidechain, message } = entry ?? {};
    if (isMeta || isSidechain || !['user', 'assistant'].includes(type)) continue;
    const content = typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : message?.content;
    if (!Array.isArray(content)) continue;
    const said = content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n').trim();
    if (type === 'user' && said) prompt = said;
    if (type === 'user' && said && !said.startsWith('<')) goal ??= said; // not a command such as /clear
    if (type === 'assistant' && message.stop_reason === 'end_turn' && said && prompt) last = { prompt, answer: said };
  }
  return last && { ...last, ...(!long && { goal }) };
}

const claude = {
  home: 'claude',
  label: 'Claude',
  // Commands, pasted images and turns that Claude Code starts by itself.
  ignore: /^[/!#<]|\[Image\b/,
  named: /^(codex|gemini|agy|local):\s+(?=\S)/i, // the space tells it from an address such as local:8080
  work: true,
  quotaHint: (left, others) => `The user's Claude quota is at ${left}% (other destinations: ${others}). For self-contained work, consider the delegate-models skill and say so briefly.`,
  read(input) {
    const seen = claudeTranscript(input.transcript_path);
    return {
      // People type here. Scripts (`claude -p`, the SDK) expect Claude's own answer. One started from inside a
      // session inherits its entry point, but Claude Code marks it as not attended.
      attended: ['cli', 'claude-desktop', 'claude-vscode'].includes(process.env.CLAUDE_CODE_ENTRYPOINT)
        && process.env.CLAUDE_CODE_SESSION_ATTENDED !== '0',
      ...seen,
      exchange: () => (seen.answered ? claudeExchange(input.transcript_path) : undefined),
    };
  },
  write,
};

const LONG = 4000000; // bytes read from the end of a transcript; a longer one is not a new session

// The end of the file, and its first line.
function ends(path, { limit = LONG, includeHead = false } = {}) {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    const part = (from, length) => {
      const buffer = Buffer.alloc(length);
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, length, from));
    };
    const head = includeHead ? part(0, Math.min(size, 1000000)) : '';
    return { first: head.slice(0, head.indexOf('\n') + 1), text: part(Math.max(0, size - limit), Math.min(size, limit)), long: size > limit };
  } finally {
    closeSync(fd);
  }
}

// Codex's last final answer and the request before it. Codex also records its own texts as the user's: they start
// with a tag or with the title of AGENTS.md.
function codexExchange(text) {
  let prompt;
  let last = null;
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const { type, role, phase, content } = entry?.payload ?? {};
    if (entry?.type !== 'response_item' || type !== 'message' || !Array.isArray(content)) continue;
    const said = content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n').trim();
    if (role === 'user' && said && !/^(?:<|# AGENTS\.md)/.test(said)) prompt = said;
    if (role === 'assistant' && phase === 'final_answer' && said && prompt) last = { prompt, answer: said };
  }
  return last;
}

// The hook's input does not say who is typing. The first line of the transcript does: `source` is "exec" for
// `codex exec`, and `originator` names the program, because scripts on the app server have the same `source` as the
// editors. Codex does not promise this format, so whatever is missing or unknown means that nobody is typing.
function codexTranscript(path) {
  const nobody = { attended: false, answered: true };
  if (!path || !existsSync(path)) return nobody;
  const { first: line, text, long } = ends(path, { includeHead: true });
  let first;
  try { first = JSON.parse(line); } catch { return nobody; }
  const answered = long || text.includes('"role":"assistant"');
  const { source, originator } = first?.type === 'session_meta' && first.payload ? first.payload : {};
  return {
    terminal: /^codex(?:-tui|_cli_rs)$/.test(originator),
    attended: ['cli', 'vscode'].includes(source) && /^(?:codex-tui|codex_cli_rs|codex_vscode|Codex .+)$/.test(originator),
    answered,
    exchange: () => (answered ? codexExchange(text) : undefined),
  };
}

const NAMES = { claude: 'Claude', agy: 'Gemini', local: 'The local model' };

// Codex heads every blocked prompt with a red "Blocked by hook" and shows Markdown as written. Its terminal applies
// ANSI styles, only in `systemMessage`, so there the answer goes in that field and says whose it is. The editor and
// the desktop app are not known to apply them, and get the plain text.
function codexWrite(result, { terminal }) {
  if (!terminal || !result.reply) return write(result);
  const { from, answer, note } = result.reply;
  let text;
  // Failing here would let the prompt through to Codex, private or not.
  try { text = toAnsi(answer); } catch { return write(result); }
  print({ decision: 'block', reason: note, systemMessage: `\x1b[1m${NAMES[from]} answered, through mognet. Nothing went wrong.\x1b[0m\n\n${text}\n` });
}

const codex = {
  home: 'codex',
  label: 'Codex',
  // As above, and prompts that name a Codex skill ($name) or plugin.
  ignore: /^[/!#<]|\[Image\b|(?:^|[\s[])\$[a-z]|\]\(plugin:/,
  // As above.
  named: /^(claude|gemini|agy|local):\s+(?=\S)/i,
  work: false,
  read(input, session) {
    if (input.agent_id) return null; // a subagent, with its parent's session id
    const { attended, answered, terminal, exchange } = codexTranscript(input.transcript_path);
    // `own` is mognet's own record that Codex got a prompt of this session. The transcript covers the sessions
    // that mognet has not seen, or has forgotten.
    return attended ? { attended, answered: Boolean(session.own) || answered, size: 0, terminal, exchange } : null;
  },
  write: codexWrite,
};

// What agy's transcript tells: whether Gemini has answered, the context of its last call, and its last final answer (one
// that calls no tool) with the request before it. agy does not promise this format.
function agyTranscript(id) {
  const path = join(homedir(), '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  if (!/^[\w-]+$/.test(id) || !existsSync(path)) return { answered: false, size: 0, exchange: () => undefined };
  const { text, long } = ends(path);
  let answered = long;
  let size = 0;
  let prompt;
  let last = null;
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const { type, status, content, tool_calls: tools } = entry ?? {};
    if (type === 'USER_INPUT' && typeof content === 'string') prompt = (/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content).trim();
    if (type !== 'PLANNER_RESPONSE' || status !== 'DONE') continue;
    answered = true;
    size = (entry.input_tokens ?? 0) + (entry.cache_read_tokens ?? 0);
    if (!tools?.length && typeof content === 'string' && content.trim() && prompt) last = { prompt, answer: content.trim() };
  }
  return { answered, size, exchange: () => (answered ? last : undefined) };
}

// Whether a person is typing, from the command line of the agy that started this hook: neither the hook's input nor the
// transcript says it. With `-p` and the other ways to run agy from a program nobody is, and whatever cannot be read
// counts as nobody. The desktop app and the IDE are other programs, so they count as nobody too.
export function typedInAgy(commandLine) {
  const [program = '', ...args] = (commandLine.match(/(?:"(?:\\.|[^"\\])*"|[^\s"])+/g) ?? []).map((a) => a.replaceAll('"', ''));
  return /(?:^|[\\/])agy(?:\.exe)?$/i.test(program)
    && !/^[^-]/.test(args[0] ?? '-') // a subcommand such as `acp` or `server`
    && !args.some((a) => /^--?(?:p|print|prompt|input-format|output-format|hub|remote-agent)(?:=|$)/.test(a));
}
const isAgy = (line) => /^(?:"[^"]*[\\/]|\S*[\\/])?agy(?:\.exe)?"?(?:\s|$)/i.test(line);
function agyCommandLine() {
  if (process.platform !== 'win32') {
    try {
      const all = new Map(processes().map((p) => [p.pid, p]));
      for (let p = all.get(process.ppid), i = 0; p && i < 4; p = all.get(p.parent), i++) if (isAgy(p.line)) return p.line;
    } catch { /* nobody, as below */ }
    return '';
  }
  const look = `$id = ${process.ppid}; foreach ($i in 1..4) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if (-not $p) { break }; if ($p.Name -eq 'agy.exe') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $p.CommandLine; break }; $id = $p.ParentProcessId }`;
  try {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', look], { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

// agy's two events take different output, both strict: an unknown key makes agy ignore it all, and call Gemini.
// Of what a hook can say, its terminal shows only errors, as they are, ANSI styles included.
function agyWrite({ block, reply, messages = [], context }, { step }) {
  let text = block;
  if (reply) {
    // Failing here would let the prompt through to Gemini, private or not.
    try { text = `\x1b[0m\x1b[1m${NAMES[reply.from] ?? 'Codex'} answered, through mognet. Nothing went wrong.\x1b[0m\n\n${toAnsi(reply.answer)}\n\n${reply.note}`; } catch {}
  }
  if (step === 'prompt') return block && print({ decision: 'deny', reason: text });
  const error = (userMessage) => ({ errorMessage: { userMessage } });
  if (block) return print({ injectSteps: [error(text)], terminationBehavior: 'terminate' });
  const steps = [...(messages.length ? [error(messages.join(' '))] : []), ...(context ? [{ systemMessage: { systemMessage: context } }] : [])];
  print(steps.length ? { injectSteps: steps } : {});
}

const agy = {
  home: 'agy',
  label: 'Gemini',
  prefix: 'gemini',
  step: (input) => (input.hook_event_name === 'UserPromptSubmit' ? 'prompt' : 'answer'),
  ignore: /^[/!#<]|\[Image\b/,
  named: /^(claude|codex|local):\s+(?=\S)/i,
  work: false,
  read(input, session) {
    // 'answer' comes before every call to the model, also after each tool and in turns that nobody asked for: only the
    // first call after a prompt that a person typed counts.
    if (this.step(input) === 'prompt' ? !typedInAgy(agyCommandLine()) : input.invocationNum || !session.pending) return null;
    const { answered, ...seen } = agyTranscript(input.session_id ?? input.conversationId);
    return { attended: true, ...seen, answered: Boolean(session.own) || answered, group: /^gemini/i.test(input.modelName ?? 'gemini') ? 'Gemini' : 'Claude' };
  },
  write: agyWrite,
};

export const harnesses = { claude, codex, agy };
