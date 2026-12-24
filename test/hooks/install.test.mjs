// The Claude Code hook settings. No model, vendor CLI or network is called.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import test, { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installAgents, temporaryHome } from '../../fixtures/home.mjs';

const temp = temporaryHome('install');

const { hook, work } = await import('../../src/hooks/install.mjs');

const file = join(temp, '.claude', 'settings.json');
const script = fileURLToPath(new URL('../../hook.mjs', import.meta.url)).replaceAll('\\', '/');
const ours = { type: 'command', command: `node "${script}"`, timeout: 2400 };
const other = { type: 'command', command: 'node C:/tools/other-hook.mjs', timeout: 5 };
const put = (value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const saved = () => JSON.parse(readFileSync(file, 'utf8'));
// What hook() printed.
const said = (t, action) => {
  const log = t.mock.method(console, 'log', () => {});
  try {
    hook(action);
    return log.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  } finally {
    log.mock.restore();
  }
};
beforeEach(() => rmSync(join(temp, '.claude'), { recursive: true, force: true }));

test('without settings.json, status and off say off and create nothing', (t) => {
  assert.equal(said(t), 'mognet is off');
  assert.equal(said(t, 'off'), 'mognet is off');
  assert.equal(existsSync(join(temp, '.claude')), false);
});

test('without settings.json, on creates it with only mognet\'s hook, 2400 s timeout, indented by 2', (t) => {
  assert.match(said(t, 'on'), /^mognet on/);
  const expected = { hooks: { UserPromptSubmit: [{ hooks: [ours] }] } };
  assert.deepEqual(saved(), expected);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(expected, null, 2) + '\n');
  assert.equal(said(t), 'mognet is on');
});

test('on then off gives back exactly the user\'s settings, other hooks included', (t) => {
  const before = { model: 'x', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other' }] }], Stop: [{ hooks: [other] }] } };
  put(before);
  said(t, 'on');
  assert.equal(said(t), 'mognet is on');
  said(t, 'off');
  assert.deepEqual(saved(), before);
  assert.equal(said(t), 'mognet is off');
});

test('on then off leaves no hooks or UserPromptSubmit object that was not there', (t) => {
  put({ model: 'x' });
  said(t, 'on');
  said(t, 'off');
  assert.deepEqual(saved(), { model: 'x' });
  put({ hooks: { Stop: [{ hooks: [other] }] } });
  said(t, 'on');
  said(t, 'off');
  assert.deepEqual(saved(), { hooks: { Stop: [{ hooks: [other] }] } });
});

test('off removes only mognet\'s hook from a shared group, keeping its other hooks and properties', (t) => {
  put({ hooks: { UserPromptSubmit: [{ matcher: '', hooks: [other, ours] }, { hooks: [{ type: 'command', command: 'third' }] }] } });
  said(t, 'off');
  assert.deepEqual(saved(), { hooks: { UserPromptSubmit: [{ matcher: '', hooks: [other] }, { hooks: [{ type: 'command', command: 'third' }] }] } });
});

test('off drops a group left empty, and keeps the groups around it', (t) => {
  const first = { hooks: [other] };
  const last = { matcher: 'x', hooks: [{ type: 'command', command: 'third' }] };
  put({ hooks: { UserPromptSubmit: [first, { matcher: 'm', hooks: [ours] }, last] } });
  said(t, 'off');
  assert.deepEqual(saved(), { hooks: { UserPromptSubmit: [first, last] } });
});

test('on replaces an older mognet hook, wherever it is, so the new timeout applies', (t) => {
  const old = { type: 'command', command: `"C:\\Program Files\\nodejs\\node.exe" "${script.replaceAll('/', '\\')}"`, timeout: 10 };
  put({ hooks: { UserPromptSubmit: [{ matcher: '', hooks: [other, old] }] } });
  assert.equal(said(t), 'mognet is on');
  said(t, 'on');
  assert.deepEqual(saved(), { hooks: { UserPromptSubmit: [{ matcher: '', hooks: [other] }, { hooks: [ours] }] } });
  said(t, 'on');
  assert.equal(saved().hooks.UserPromptSubmit.length, 2, 'on twice adds no second copy');
});

test('a hook running another script, or with no command, is not mognet\'s', (t) => {
  put({ hooks: { UserPromptSubmit: [{ hooks: [other, { type: 'prompt', prompt: 'hi' }, { type: 'command', command: 'node "C:/elsewhere/hook.mjs"' }] }] } });
  assert.equal(said(t), 'mognet is off');
});

test('a group without hooks does not crash, and on and off keep it', (t) => {
  const before = { hooks: { UserPromptSubmit: [{ matcher: 'x' }, null] } };
  put(before);
  assert.equal(said(t), 'mognet is off');
  said(t, 'on');
  assert.deepEqual(saved().hooks.UserPromptSubmit.slice(0, 2), [{ matcher: 'x' }, null]);
  said(t, 'off');
  assert.deepEqual(saved(), before);
});

test('off when already off does not rewrite the file', (t) => {
  const text = '{"model":"x","hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"other"}]}]}}';
  put(text);
  assert.equal(said(t, 'off'), 'mognet is off');
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('a damaged settings.json gives a clear error for status, on and off, and stays untouched', (t) => {
  for (const text of ['{"model": "x",', 'null', '[]', '{"hooks": "x"}', '{"hooks": {"UserPromptSubmit": {}}}']) {
    put(text);
    for (const action of [undefined, 'on', 'off']) {
      assert.throws(() => said(t, action), /settings\.json is damaged/, `${text} ${action}`);
      assert.equal(readFileSync(file, 'utf8'), text);
    }
  }
});

test('a settings.json starting with a byte order mark is read', (t) => {
  put('\uFEFF{"model":"x"}');
  said(t, 'on');
  assert.deepEqual(saved(), { model: 'x', hooks: { UserPromptSubmit: [{ hooks: [ours] }] } });
});

test('on Linux `work ask` needs the program that asks', { skip: ['win32', 'darwin'].includes(process.platform) }, (t) => {
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = installAgents('codex');
  assert.throws(() => work('ask'), /needs zenity/);
});

test('work is off by default, keeps the other settings, and renews an installed hook', (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const config = join(temp, '.mognet', 'config.json');
  process.env.PATH = `${installAgents('zenity')}${delimiter}${process.env.PATH}`;
  work();
  assert.match(log.mock.calls.at(-1).arguments[0], /: off$/);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, '{"kb":"read"}');
  work('on');
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { kb: 'read', work: 'on' });
  assert.equal(existsSync(file), false); // it does not turn the hook on by itself
  put({ hooks: { UserPromptSubmit: [{ hooks: [{ ...ours, timeout: 600 }] }] } });
  work('on');
  assert.deepEqual(saved().hooks.UserPromptSubmit, [{ hooks: [ours] }]);
  work('ask');
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).work, 'ask');
  work('off');
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).work, 'off');
  assert.throws(() => work('yes'), /usage/);
});
