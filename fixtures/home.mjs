import { after } from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Windows keeps a folder busy for a moment after the process that used it has ended.
const remove = (folder) => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

// Call before importing modules that resolve paths from the user's home.
// node --test isolates each test file in its own process.
export function temporaryHome(name) {
  const home = mkdtempSync(join(tmpdir(), 'mognet-' + name + '-'));
  after(() => remove(home));
  process.env.HOME = process.env.USERPROFILE = home;
  delete process.env.CODEX_HOME;
  delete process.env.MOGNET_CHILD;
  process.env.PATH = `${installAgents('claude', 'codex', 'agy')}${delimiter}${process.env.PATH}`;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  return home;
}

// A program that runs `script` with node, whatever the system. Put its folder in PATH.
export function fakeProgram(folder, name, script, ...args) {
  if (process.platform === 'win32') {
    writeFileSync(join(folder, `${name}.cmd`), `@"${process.execPath}" "${script}" ${args.join(' ')} %*\r\n`);
  } else {
    writeFileSync(join(folder, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" ${args.join(' ')} "$@"\n`, { mode: 0o755 });
  }
}

// A folder where these agents look installed: they only fail. With it alone in PATH, no other agent is found.
export function installAgents(...names) {
  const folder = mkdtempSync(join(tmpdir(), 'mognet-installed-'));
  after(() => remove(folder));
  for (const name of names) fakeProgram(folder, name, join(folder, 'missing.mjs'));
  return folder;
}

export function installQuotaCLIs(temp) {
  const fakes = join(temp, 'fakes');
  mkdirSync(fakes);
  copyFileSync(new URL('./quota-cli.mjs', import.meta.url), join(fakes, 'fake.mjs'));
  for (const who of ['claude', 'codex', 'agy']) fakeProgram(fakes, who, join(fakes, 'fake.mjs'), who);
  process.env.PATH = `${fakes}${delimiter}${process.env.PATH}`;
}
