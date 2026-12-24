// Codex's hooks.json. No model, vendor CLI or network is called.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';

const temp = mkdtempSync(join(tmpdir(), 'mognet-install-codex-'));
after(() => rmSync(temp, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = temp;
delete process.env.CODEX_HOME; // it would point to the real one

const { hook, status } = await import('../install.mjs');

const file = join(temp, '.codex', 'hooks.json');
const settings = join(temp, '.claude', 'settings.json');
const script = fileURLToPath(new URL('../hook.mjs', import.meta.url)).replaceAll('\\', '/');
const ours = { type: 'command', command: `node "${script}" codex`, timeout: 660, additionalContextLimit: 8000 };
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const saved = () => JSON.parse(readFileSync(file, 'utf8'));
const said = (t, run) => {
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  try {
    run();
    return [...log.mock.calls, ...error.mock.calls].map((c) => c.arguments.join(' ')).join('\n');
  } finally {
    log.mock.restore();
    error.mock.restore();
  }
};
beforeEach(() => { for (const dir of ['.codex', '.claude']) rmSync(join(temp, dir), { recursive: true, force: true }); });

test('on writes only Codex\'s file and says that Codex must approve the hook', (t) => {
  assert.match(said(t, () => hook('on', 'codex')), /\/hooks/);
  assert.deepEqual(saved(), { hooks: { UserPromptSubmit: [{ hooks: [ours] }] } });
  assert.equal(existsSync(settings), false);
  assert.equal(said(t, status), 'Claude Code: off\nCodex: on\nAntigravity: off');
  assert.equal(said(t, () => status('codex')), 'Codex: on');
  said(t, () => hook('on'));
  said(t, () => hook('off', 'codex'));
  assert.equal(said(t, status), 'Claude Code: on\nCodex: off\nAntigravity: off');
});

test('on then off gives back exactly the hooks already there', (t) => {
  const before = {
    description: 'mine',
    hooks: {
      SessionStart: [{ hooks: [{ command: 'C:\\x\\bootstrap.cmd', type: 'command' }] }],
      PostToolUse: [{ hooks: [{ command: 'C:\\x\\findings.cmd --channel context', type: 'command' }], matcher: 'mcp__.*' }],
      UserPromptSubmit: [{ hooks: [{ command: 'other', type: 'command' }] }],
    },
  };
  put(file, JSON.stringify(before));
  said(t, () => hook('on', 'codex'));
  assert.deepEqual(saved(), { ...before, hooks: { ...before.hooks, UserPromptSubmit: [...before.hooks.UserPromptSubmit, { hooks: [ours] }] } });
  said(t, () => hook('off', 'codex'));
  assert.deepEqual(saved(), before);
});

test('a damaged hooks.json is refused and stays untouched, and the other status is still shown', (t) => {
  for (const text of ['{"hooks": {', '[]', '{"hooks": []}', '{"hooks": {"UserPromptSubmit": {}}}']) {
    put(file, text);
    for (const action of ['on', 'off']) assert.throws(() => said(t, () => hook(action, 'codex')), /hooks\.json is damaged/, text);
    const code = process.exitCode;
    assert.match(said(t, status), /^Claude Code: off\nAntigravity: off\nCodex: .*hooks\.json is damaged/);
    assert.equal(process.exitCode, 1);
    process.exitCode = code;
    assert.equal(readFileSync(file, 'utf8'), text);
  }
});

test('an unknown name is refused and writes nothing', () => {
  for (const name of ['gemini', 'toString', '']) {
    assert.throws(() => hook('on', name), /usage/);
    assert.throws(() => status(name), /usage/);
  }
  assert.equal(existsSync(file) || existsSync(settings), false);
});
