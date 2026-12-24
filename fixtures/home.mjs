import { after } from 'node:test';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Call before importing modules that resolve paths from the user's home.
// node --test isolates each test file in its own process.
export function temporaryHome(name) {
  const home = mkdtempSync(join(tmpdir(), 'mognet-' + name + '-'));
  after(() => rmSync(home, { recursive: true, force: true }));
  process.env.HOME = process.env.USERPROFILE = home;
  delete process.env.CODEX_HOME;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  return home;
}

export function installQuotaCLIs(temp) {
  const fakes = join(temp, 'fakes');
  mkdirSync(fakes);
  copyFileSync(new URL('./quota-cli.mjs', import.meta.url), join(fakes, 'fake.mjs'));
  for (const who of ['claude', 'codex', 'agy']) {
    if (process.platform === 'win32') {
      writeFileSync(join(fakes, `${who}.cmd`), `@"${process.execPath}" "${join(fakes, 'fake.mjs')}" ${who} %*\r\n`);
    } else {
      writeFileSync(join(fakes, who), `#!/bin/sh\nexec "${process.execPath}" "${join(fakes, 'fake.mjs')}" ${who} "$@"\n`);
      chmodSync(join(fakes, who), 0o755);
    }
  }
  process.env.PATH = `${fakes}${delimiter}${process.env.PATH}`;
}
