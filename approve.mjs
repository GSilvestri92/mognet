// `work ask`: which of Codex's requests need the user, and the Windows dialog that asks. No answer means no.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const WAIT = 300000; // for an answer
// Files here can make a harmless command run others, or change what the agents may do.
const GUARDED = /^\.(?:git|codex|claude)$/i;
// Leaves this computer or the branch: asked every time.
const PUBLISH = /\b(?:push|merge|publish|deploy|release)\b|\bgh\b/i;

// The real place of a path that may not exist yet: links are followed as far as it does.
function real(path) {
  try { return realpathSync.native(path); } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

export function inside(folder, path) {
  // A stream (.git::$DATA) is another name for the same file.
  if (path.replace(/^[a-z]:/i, '').includes(':')) return false;
  const way = relative(real(folder), real(resolve(folder, path)));
  // So is a short name (GIT~1). Those of existing files are already resolved: the folder itself may have one.
  return !isAbsolute(way) && !/~\d/.test(way) && !way.split(sep).some((part) => part === '..' || GUARDED.test(part));
}

// Codex reports a command quoted as for a POSIX shell: raw in single quotes, with backslashes doubled in double quotes.
const SHELL = /^"[A-Z]:\\\\(?:Windows\\\\System32\\\\WindowsPowerShell\\\\v1\.0\\\\powershell|Program Files\\\\PowerShell\\\\7\\\\pwsh)\.exe" -Command (?:'([^']*)'|"((?:[^"\\]|\\.)*)")$/is;
// What PowerShell gets, or undefined when the command is written in another way.
function script(command) {
  const found = SHELL.exec(command);
  return found?.[1] ?? found?.[2]?.replace(/\\(["\\$\x60])/g, '$1');
}

const READERS = /^(?:get-content|get-childitem|get-location|test-path|select-string|rg)$/i;
const GIT_READ = /^git (?:status|diff|log)(?: (?:--short|--stat|--oneline|--cached|--staged|--name-only|-\d+))*$/;

// One plain command that only reads this folder. Whatever is not clearly so is asked.
export function onlyReads(command, cwd) {
  const text = script(command);
  if (!text || !/^[\x20-\x7e]+$/.test(text) || /[;&|<>`$(){}@#%]/.test(text)) return false;
  if (GIT_READ.test(text)) return true;
  // Quotes glued to other text are joined by PowerShell: too clever to judge.
  if (!/^(?:(?:"[^"]*"|'[^']*'|[^\s'"]+)(?: +|$))+$/.test(text)) return false;
  const words = text.match(/"[^"]*"|'[^']*'|[^\s'"]+/g);
  if (!READERS.test(words[0])) return false;
  return words.slice(1).every((word) => {
    const value = word.replace(/^(['"])(.*)\1$/, '$2');
    if (/^--(?:pre|hostname-bin)/.test(value) || value.includes('..')) return false;
    if (value.startsWith('-')) return !/[:\\/]/.test(value);
    // Commas make a list, unless they are in quotes.
    if (value !== word && value.includes(',')) return false;
    return value.split(',').every((path) => !/^[\\/~]/.test(path)
      && (!path.includes(':') || /^[a-z]:\\[^:]*$/i.test(path)) && inside(cwd, path));
  });
}

// null when a request needs no answer, else what to show the user. `item` is the file change it is about.
export function question({ method, params }, item, folder) {
  if (method === 'item/fileChange/requestApproval') {
    const paths = (item?.changes ?? []).flatMap((c) => [c.path, c.kind?.move_path]).filter(Boolean);
    if (paths.length && !params.grantRoot && paths.every((path) => inside(folder, path))) return null;
    return { title: 'Codex wants to change files outside this folder, or protected ones', text: paths.join('\n') || 'unknown files', reason: params.reason };
  }
  const { command, reason, networkApprovalContext: network } = params;
  const cwd = params.cwd ?? folder;
  const plain = params.kind === 'command' && Boolean(command) && !network;
  if (plain && !reason && inside(folder, cwd) && onlyReads(command, cwd)) return null;
  return {
    title: network ? 'Codex wants to use the network' : params.kind === 'writeStdin' ? 'Codex wants to type into a running command' : 'Codex wants to run a command',
    text: [command && (script(command) ?? command), network && JSON.stringify(network)].filter(Boolean).join('\n') || 'unknown command',
    cwd, reason,
    // Only the very same command in the same folder is remembered.
    key: plain && !PUBLISH.test(command) ? `${cwd}\n${command}` : undefined,
  };
}

// Characters that would hide or reorder part of a command are written out.
export const visible = (text) => String(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === '\n' ? '\r\n' : `\\u{${c.codePointAt(0).toString(16)}}`));

// The request arrives on stdin, so nothing the agent wrote is ever part of this script.
const DIALOG = `
$ErrorActionPreference = 'Stop'
$q = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object Windows.Forms.Form -Property @{ Text = 'mognet'; ClientSize = '640,330'; StartPosition = 'CenterScreen'; TopMost = $true; MinimizeBox = $false; MaximizeBox = $false; FormBorderStyle = 'FixedDialog'; Font = (New-Object Drawing.Font 'Segoe UI', 10) }
$l = New-Object Windows.Forms.Label -Property @{ Text = $q.title; Location = '16,12'; Size = '608,24'; UseMnemonic = $false; Font = (New-Object Drawing.Font 'Segoe UI', 11, ([Drawing.FontStyle]::Bold)) }
$t = New-Object Windows.Forms.TextBox -Property @{ Text = $q.text; Location = '16,42'; Size = '608,150'; Multiline = $true; ReadOnly = $true; ScrollBars = 'Vertical'; Font = (New-Object Drawing.Font 'Consolas', 10) }
$d = New-Object Windows.Forms.TextBox -Property @{ Text = $q.details; Location = '16,200'; Size = '608,72'; Multiline = $true; ReadOnly = $true; ScrollBars = 'Vertical'; BorderStyle = 'None' }
$no = New-Object Windows.Forms.Button -Property @{ Text = 'Refuse'; Location = '504,284'; Size = '120,32'; DialogResult = 'No' }
$yes = New-Object Windows.Forms.Button -Property @{ Text = 'Allow once'; Location = '376,284'; Size = '120,32'; DialogResult = 'Yes' }
$f.Controls.AddRange(@($l, $t, $d, $no, $yes))
if ($q.repeat) { $f.Controls.Add((New-Object Windows.Forms.Button -Property @{ Text = 'Allow in this conversation'; Location = '168,284'; Size = '200,32'; DialogResult = 'Retry' })) }
$f.CancelButton = $no
$f.ActiveControl = $no
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = $q.wait }
$timer.Add_Tick({ $f.DialogResult = 'No' })
$timer.Start()
$f.Add_Shown({ $f.Activate() })
# Windows applies the hidden start of this process to its first window: spend that on a showing nobody sees.
$f.Show()
$f.Hide()
switch ($f.ShowDialog()) { 'Yes' { 'once' } 'Retry' { 'always' } default { 'no' } }
`;

// Resolves to 'once', 'always' or 'no'. A window that cannot open is a no.
export function ask(q, { signal, wait = WAIT } = {}) {
  return new Promise((done) => {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(DIALOG, 'utf16le').toString('base64')],
      { windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stdin.on('error', () => {});
    child.on('error', () => done('no'));
    child.on('close', () => done(['once', 'always'].includes(out.trim()) ? out.trim() : 'no'));
    const details = [`Folder: ${q.cwd ?? q.folder}`, q.reason && `Codex says: ${q.reason}`, `No answer in ${Math.round(wait / 60000)} minutes means no.`].filter(Boolean).join('\n');
    child.stdin.end(Buffer.from(JSON.stringify({ title: q.title, text: visible(q.text), details: visible(details), repeat: Boolean(q.key), wait })).toString('base64'));
  });
}
