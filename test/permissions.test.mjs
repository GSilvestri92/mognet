import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { execFileSync } from 'node:child_process';

const home = mkdtempSync(join(tmpdir(), 'mognet-permissions-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
globalThis.fetch = async () => { throw new Error('no network in tests'); };

const { wantsWrite, risks, resolveWrite } = await import('../permissions.mjs');

test('write verbs need a project target and a negation applies only to its verb', () => {
  for (const p of ['fix the bug in calc.js', 'aggiungi una funzione', 'update the README', 'sposta a.js',
    'cambia il file', 'move the file', 'change code', 'non funziona, correggi calc.js', "don't edit a.js, fix b.js"]) {
    assert.ok(wantsWrite(p), p);
  }
  for (const p of ['why does this test fail?', 'write a haiku', 'spiega il codice', 'scrivi un testo',
    'non modificare file', 'senza modificare calc.js', "don't edit code", 'do not change tests', 'without changing files']) {
    assert.ok(!wantsWrite(p), p);
  }
});

test('risks reports missing git, dirty files and the main branch as codes', () => {
  process.env.GIT_CEILING_DIRECTORIES = process.cwd();
  assert.deepEqual(risks(home), ['no-git']);
  execFileSync('git', ['-C', home, 'init', '-q', '-b', 'main']);
  assert.deepEqual(risks(home), ['main']);
  writeFileSync(join(home, 'a.txt'), 'a');
  assert.deepEqual(risks(home), ['dirty', 'main']);
});

const request = { name: 'claude', s: { cwd: home }, prompt: 'fix calc.js', cwdRisks: [] };
const write = { ...request, options: { write: true } };

test('ordinary questions, auto mode and existing consent never inspect the working directory', async () => {
  const s = { get cwd() { assert.fail('unexpected git check'); } };
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'hello', s }), false);
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'edit a.js', s, auto: true }), true);
  s.write = true;
  assert.equal(await resolveWrite({ name: 'claude', prompt: 'edit a.js', s }), true);
});

test('--write bypasses confirmation only for clean non-Codex requests', async () => {
  assert.equal(await resolveWrite(write), true);
  for (const code of ['dirty', 'main', 'no-git']) {
    await assert.rejects(resolveWrite({ ...write, cwdRisks: [code] }), /nothing sent/);
  }
  const codex = { ...write, name: 'codex' };
  await assert.rejects(resolveWrite({ ...codex, options: { write: true, readOnly: true } }), /cannot combine/);
  await assert.rejects(resolveWrite(codex), /outside this folder/);
  await assert.rejects(resolveWrite({ ...codex, auto: true, s: { write: true }, confirm: () => false }), /nothing sent/);
  let question;
  assert.equal(await resolveWrite({ ...codex, confirm: (q) => { question = q; return true; } }), true);
  assert.match(question, /outside this folder/);
});

test('auto and consent skip prompts, read-only overrides both, local rejects --write', async () => {
  const confirm = () => assert.fail('unexpected question');
  for (const name of ['claude', 'codex']) {
    const auto = { ...request, name, auto: true, cwdRisks: ['main'], confirm };
    assert.equal(await resolveWrite(auto), true);
    assert.equal(await resolveWrite({ ...auto, auto: false, s: { write: true } }), true);
    assert.equal(await resolveWrite({ ...auto, s: { write: true }, options: { readOnly: true } }), false);
  }
  assert.equal(await resolveWrite({ ...request, name: 'local', auto: true }), false);
  await assert.rejects(resolveWrite({ ...write, name: 'local' }), /cannot edit/);
  assert.equal(await resolveWrite({ ...request, confirm: () => true }), true);
  assert.equal(await resolveWrite({ ...request, confirm: () => false }), false);
});
