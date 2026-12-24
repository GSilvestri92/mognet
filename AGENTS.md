# AGENTS.md
mognet is a Node (>=22, ESM, no dependencies) CLI for Windows, macOS and Linux. It routes prompts to Claude Code, Codex, Antigravity (`agy`), any one of which is enough, and a local Ollama model.

Read first: [README.md](README.md), [RULES.md](RULES.md), [docs/measurements.md](docs/measurements.md).

## Code map

Keep both entry points at the repository root. `npm link` uses `mognet.mjs`, and installed hooks store the absolute path of `hook.mjs`.

| Path | Responsibility |
|---|---|
| `mognet.mjs` | Command dispatch, quota display, context and doctor |
| `hook.mjs` | Hook events, session persistence, warnings and background quota refresh |
| `src/cli/chat.mjs` | Arguments, terminal input, interactive commands and session display |
| `src/cli/turn.mjs` | One ask or chat turn, permission checks, session updates and output |
| `src/cli/check.mjs` | Read-only second opinion from a different model family |
| `src/cli/watch.mjs` | Terminal monitor for turns in the current folder |
| `src/routing/classify.mjs` | Privacy rules, Ollama decisions and difficulty |
| `src/routing/availability.mjs` | Quota cache, lowest balance and weekly resets from the same reading |
| `src/routing/route.mjs` | Model selection, fallbacks and work handover |
| `src/agents/agents.mjs` | Vendor adapters and local attachments |
| `src/agents/installed.mjs` | Which agents are installed and which is the default destination |
| `src/agents/process.mjs` | JSON stream decoding, process list, execution and termination |
| `src/agents/quota.mjs` | Vendor CLI quota readers and parsers |
| `src/agents/codex.mjs`, `src/agents/approve.mjs` | Codex app-server and approval rules and dialog for `work ask` |
| `src/hooks/delegate.mjs` | Handover, previous exchange, deadlines and failure handling |
| `src/hooks/context.mjs` | Hints about long conversations and the `new:` handover |
| `src/hooks/harness.mjs`, `src/hooks/markdown.mjs` | Host-specific transcripts, input events and output rendering |
| `src/hooks/install.mjs` | Hook registration, status and work settings |
| `src/config.mjs`, `src/state.mjs` | Constants, settings, atomic JSON writes and per-folder conversations |
| `src/activity.mjs` | Short-lived progress records shared by CLI turns and hooks |
| `src/models.mjs`, `src/kb.mjs`, `src/permissions.mjs` | Ollama selection, optional KB grants and file write consent |

## Invariants
- Use vendors only through their own CLI and login; no API keys and no paid usage.
- Private text stays local unless the user says yes.
- Sessions stay read-only unless the user consents.
- Leave the user's own settings and hooks alone.

## Checks
Run `node --test`. Tests run offline and spend no quota. Tests under `test/` follow the source directories. Shared fixtures live in `fixtures/`, outside automatic test discovery. Call `temporaryHome()` before importing code that resolves paths at module load time.
