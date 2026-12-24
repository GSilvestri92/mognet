// The two plugins of agy. No model, vendor CLI or network is called.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';

const temp = mkdtempSync(join(tmpdir(), 'mognet-install-agy-'));
after(() => rmSync(temp, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = temp;
delete process.env.CODEX_HOME;

const { hook, status } = await import('../install.mjs');

const config = join(temp, '.gemini', 'config');
const plugins = join(config, 'plugins');
const script = fileURLToPath(new URL('../hook.mjs', import.meta.url)).replaceAll('\\', '/');
const saved = (...path) => JSON.parse(readFileSync(join(plugins, ...path), 'utf8'));
const said = (t, run) => {
  const log = t.mock.method(console, 'log', () => {});
  try {
    run();
    return log.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  } finally {
    log.mock.restore();
  }
};
beforeEach(() => rmSync(join(temp, '.gemini'), { recursive: true, force: true }));

test('on writes two plugins and nothing else, off removes them', (t) => {
  mkdirSync(join(plugins, 'other'), { recursive: true });
  writeFileSync(join(config, 'hooks.json'), '{"mine":{}}');
  assert.match(said(t, () => hook('on', 'agy')), /^mognet on: new agy sessions/);
  assert.deepEqual(readdirSync(plugins).sort(), ['mognet', 'mognet-answer', 'other']);
  assert.deepEqual(saved('mognet', 'hooks.json').hooks, { UserPromptSubmit: [{ command: 'node', args: [script, 'agy'] }] });
  // agy only loads the first one if both files name the same version of the specification.
  for (const kind of ['plugin', 'hooks']) assert.equal(saved('mognet', `${kind}.json`).$schema, `https://agent-plugins.org/schemas/1.1.0/${kind}.schema.json`);
  assert.deepEqual(saved('mognet-answer', 'hooks.json'), { mognet: { PreInvocation: [{ type: 'command', command: `node "${script}" agy`, timeout: 660 }] } });
  assert.equal(said(t, status), 'Claude Code: off\nCodex: off\nAntigravity: on');
  said(t, () => hook('off', 'agy'));
  assert.deepEqual(readdirSync(plugins), ['other']);
  assert.equal(readFileSync(join(config, 'hooks.json'), 'utf8'), '{"mine":{}}');
  assert.equal(said(t, () => status('agy')), 'Antigravity: off');
  assert.equal(said(t, () => hook('off', 'agy')), 'mognet is off in Antigravity');
});

test('status tells a missing half and a plugin disabled in agy', (t) => {
  said(t, () => hook('on', 'agy'));
  writeFileSync(join(config, 'config.json'), '{"plugins":{"mognet-answer":{"enabled":false}}}');
  assert.match(said(t, () => status('agy')), /disabled/);
  rmSync(join(plugins, 'mognet-answer'), { recursive: true });
  assert.match(said(t, () => status('agy')), /incomplete/);
  said(t, () => hook('off', 'agy'));
  assert.equal(existsSync(join(plugins, 'mognet')), false);
});

test('a plugin with the same name that mognet did not write is left alone, and so are files added to its own', (t) => {
  mkdirSync(join(plugins, 'mognet-answer'), { recursive: true });
  writeFileSync(join(plugins, 'mognet-answer', 'plugin.json'), '{"name":"mine"}');
  for (const action of ['on', 'off']) assert.throws(() => { hook('on', 'agy'); hook(action, 'agy'); }, /is not mognet's/);
  assert.equal(existsSync(join(plugins, 'mognet')), false);
  rmSync(join(plugins, 'mognet-answer'), { recursive: true });
  said(t, () => hook('on', 'agy'));
  writeFileSync(join(plugins, 'mognet', 'notes.txt'), 'x');
  said(t, () => hook('off', 'agy'));
  assert.deepEqual(readdirSync(join(plugins, 'mognet')), ['notes.txt']);
});
