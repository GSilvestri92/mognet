import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function quotas({ claude = 90, codex = 90, gemini = 90, google = 90 } = {}, { at = Date.now(), soon } = {}) {
  const row = (who, window, left) => ({ window, left, ...(who === soon && { resetsAt: at + 3_600_000 }) });
  const state = join(homedir(), '.mognet');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'quota.json'), JSON.stringify({
    claude: { at, rows: [row('claude', 'week', claude)] },
    codex: { at, rows: [row('codex', '7 days', codex)] },
    agy: { at, rows: [row('agy', 'Gemini Models, Weekly', gemini), row('agy', 'Claude and GPT models, Weekly', google)] },
  }));
}
