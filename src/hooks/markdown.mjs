// Markdown as text with ANSI styles, for a terminal that shows a hook's message as it is. Only what models commonly
// write; anything else stays as written. Every style ends with a full reset, the one code all terminals agree on.
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const ITALIC = '\x1b[3m';
const CODE = '\x1b[36m';
const WIDE = 100; // columns: a wider table would be broken by the terminal's own wrapping, so it becomes a list

// An answer is another model's text: its own escape sequences and control characters must not reach the terminal.
const clean = (text) => text.replace(/\r\n?/g, '\n').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

// `outer`: the style around this text, taken up again after each inner one.
function inline(text, outer = '') {
  const styled = (style, inner) => `${style}${inner}${RESET}${outer}`;
  const nested = (style, inner) => styled(style, inline(inner, outer + style));
  return text.replace(/(`+)(.+?)\1(?!`)|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])|(?<!\w)_(?=[^\s_])([^_]*?[^\s_])_(?!\w)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, ticks, code, bold, star, under, label, url) => {
      if (code !== undefined) return styled(CODE, code.trim() || code);
      if (bold !== undefined) return nested(BOLD, bold);
      if (label !== undefined) return label === url ? url : `${inline(label, outer)} (${url})`;
      return nested(ITALIC, star ?? under);
    });
}

const width = (text) => [...text.replace(/\x1b\[\d+m/g, '')].reduce((n, c) => n + (/\p{M}|\u200d|\ufe0f/u.test(c) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Emoji_Presentation}/u.test(c) ? 2 : 1), 0);
const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
const isRule = (line) => line !== undefined && line.includes('|') && /^[\s|:-]+$/.test(line) && line.includes('-');

function table(lines) {
  const head = cells(lines[0]);
  const rows = lines.slice(2).map(cells);
  const shown = [head.map((c) => c && `${BOLD}${inline(c, BOLD)}${RESET}`), ...rows.map((r) => head.map((_, i) => inline(r[i] ?? '')))];
  const widths = head.map((_, i) => Math.max(...shown.map((r) => width(r[i]))));
  if (widths.reduce((a, b) => a + b + 3, 0) > WIDE) {
    return shown.slice(1).map((r) => `• ${r.map((c, i) => (shown[0][i] ? `${shown[0][i]}: ${c}` : c)).filter(Boolean).join('\n  ')}`);
  }
  const line = (r) => r.map((c, i) => c + ' '.repeat(widths[i] - width(c))).join(' │ ').trimEnd();
  return [line(shown[0]), widths.map((w) => '─'.repeat(w)).join('─┼─'), ...shown.slice(1).map(line)];
}

export function toAnsi(markdown) {
  const lines = clean(markdown).trim().split('\n');
  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && !line.trim().slice(mark.length)) fence = null;
      else out.push(line && `  ${CODE}${line}${RESET}`);
      continue;
    }
    if (mark) { fence = mark; continue; }
    if (line.includes('|') && isRule(lines[i + 1])) {
      let end = i + 2;
      while (lines[end]?.includes('|')) end++;
      out.push(...table(lines.slice(i, end)));
      i = end - 1;
      continue;
    }
    const heading = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    const item = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (heading) out.push(`${BOLD}${inline(heading[1], BOLD)}${RESET}`);
    else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) out.push(`${DIM}${'─'.repeat(20)}${RESET}`);
    else if (item) out.push(`${item[1]}• ${inline(item[2])}`);
    else if (quote) out.push(`${DIM}│${RESET} ${inline(quote[1])}`);
    else out.push(inline(line));
  }
  return out.join('\n');
}
