import { execFileSync } from 'node:child_process';

// A request to change files: a writing verb and something that lives in a project. A false match only costs a question.
const WRITE_VERB = /\b(?:modific\w+|aggiung\w+|corregg\w+|sistema(?:re)?|implement\w*|rinomin\w+|refactor\w*|crea(?:re)?|scriv\w+|elimin\w+|rimuov\w+|aggiorn\w+|spost\w+|cambi\w+|mov(?:e|ing)|chang(?:e|ing)|fix\w*|add|edit|write|create|delete|remove|rename|update|editing|writing|adding|deleting|removing|renaming|updating)\b/gi;
const WRITE_TARGET = /\b(?:files?|codice|code|funzion\w+|function|classe?|tests?|repo\w*|readme|script|bug|modulo|module)\b|[\w-]+\.(?:m?[jt]sx?|py|md|json|ya?ml|toml|go|rs|cs|java|cpp|css|html|sh|ps1|star|txt)\b/i;
const NEGATED = /\b(?:non|senza|don['’]t|do not|without)\s+$/i;

export function wantsWrite(prompt) {
  if (!WRITE_TARGET.test(prompt)) return false;
  for (const match of prompt.matchAll(WRITE_VERB)) {
    if (!NEGATED.test(prompt.slice(0, match.index))) return true;
  }
  return false;
}

// Why changes in this folder would be hard to review or undo.
export function risks(cwd) {
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const found = [];
    if (git('status', '--porcelain')) found.push('dirty');
    if (/^(main|master)$/.test(git('branch', '--show-current'))) found.push('main');
    return found;
  } catch {
    return ['no-git'];
  }
}

const warnings = {
  dirty: 'there are uncommitted changes',
  main: 'the branch is main or master',
  'no-git': 'this is not a git repository, so git cannot undo changes',
  codex: 'Codex can also write outside this folder',
};

// Return this turn's permission. Only an explicit grant survives auto mode.
export async function resolveWrite({ name, prompt, s, options = {}, auto = false, cwdRisks, confirm }) {
  if (name === 'local' && options.write) throw new Error('the local model cannot edit files');
  if (options.readOnly && options.write) throw new Error('cannot combine --read-only and --write');
  if (name === 'local' || options.readOnly) return false;
  if (!options.write && (auto || s.write)) return true;
  if (!options.write && !wantsWrite(prompt)) return false;

  if (name === 'codex' && options.write && !confirm) {
    throw new Error(`nothing sent: ${warnings.codex}. Confirm writing in a terminal.`);
  }
  const found = [...(cwdRisks ?? risks(s.cwd))];
  if (name === 'codex') found.push('codex');
  if (options.write && !found.length) return true;
  const warning = found.length ? ` Note: ${found.map((code) => warnings[code]).join('; ')}.` : '';
  if (await confirm?.(`Let ${name} edit files in ${s.cwd}?${warning} [y/N] `)) return true;
  if (options.write) throw new Error(`nothing sent: writing was not allowed.${warning}`);
  console.error(confirm ? '[read-only: the files stay as they are]' : '[read-only: add --write to let it edit files]');
  return false;
}
