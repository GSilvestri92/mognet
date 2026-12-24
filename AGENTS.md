# AGENTS.md
mognet is a Windows Node (>=22, ESM, no dependencies) CLI that routes prompts to Claude Code, Codex, Antigravity (`agy`) and a local Ollama model.

Read first: [README.md](README.md), [RULES.md](RULES.md), [docs/measurements.md](docs/measurements.md).

## Code map
- `mognet.mjs`: CLI commands and `doctor`
- `chat.mjs`: turns and the interactive loop
- `agents.mjs`: one function per vendor
- `codex.mjs`: Codex turns that stop for approval (`work ask`)
- `approve.mjs`: which requests need the user, and the window that asks
- `check.mjs`: second opinion from another model family (`--check`, `/check`)
- `permissions.mjs`: write consent
- `state.mjs`: saved conversations per folder
- `route.mjs`: destination choice and private-text detection
- `models.mjs`: which Ollama models decide and answer (`mognet model`)
- `quota.mjs`: quota checks through vendor CLIs
- `kb.mjs`: optional Cartographer KB, off by default
- `hook.mjs`: the prompt hook, common to every program it runs in
- `harness.mjs`: one adapter per program (Claude Code, Codex, `agy`): who is typing, first prompt or not, output
- `markdown.mjs`: Markdown to ANSI styles, for answers shown in Codex's terminal
- `install.mjs`: `on`/`off`/`status`/`work`
- `config.mjs`: shared constants and atomic JSON files

## Invariants
- Use vendors only through their own CLI and login; no API keys and no paid usage.
- Private text stays local unless the user says yes.
- Sessions stay read-only unless the user consents.
- Leave the user's own settings and hooks alone.

## Checks
Run `node --test`. Tests run offline and spend no quota.
