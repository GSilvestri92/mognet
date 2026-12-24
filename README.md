# mognet

Named after the moogles' mail network in Final Fantasy IX: every request is a letter, delivered to whoever should answer it.

Tools to split work across the Claude, ChatGPT and Google subscriptions and a local Ollama model. Every vendor is used only through its own CLI and login; no token is read or copied.

Status: quota, settings, conversations and automatic routing. Node, no dependencies, Windows.

It runs only when asked: `ask` and `chat` use it for that request, and Claude Code, Codex and agy keep working on their own. The one automatic part is the Claude Code hook below, which is off until turned on.

```powershell
node mognet.mjs quota
```

Remaining quota of Claude Code (`claude -p /usage`), Codex (`codex app-server`, `account/rateLimits/read`) and Antigravity (`agy usage`). No model is called.

```powershell
node mognet.mjs doctor
```

Checks logins, API keys that would cause billing, and the Ollama context length.

```powershell
node mognet.mjs context 65536
```

Sets `OLLAMA_CONTEXT_LENGTH` for the user. Ollama must be restarted.

## On and off

```powershell
node mognet.mjs on
```

```powershell
node mognet.mjs off
```

`on` adds the Claude Code hook, `off` removes it, `status` says which. Off is the normal state. When on, the hook only shows a line when the Claude quota is under 20%, or when the conversation passes another 150k tokens of context, and may suggest delegating. It cannot change the model, and it never blocks. `MOGNET_HOOK=off` silences it for one shell.

## Automatic routing

```powershell
node mognet.mjs chat
```

An interactive loop: the first prompt is routed, the following ones stay in the same conversation. `/new` starts over, `/to <name> <prompt>` forces a destination. `node mognet.mjs route "<prompt>"` only shows the choice.

1. Fixed rules: written secrets, IBAN, tax code or "confidential" stay local; a request naming both Codex and Gemini goes to Claude.
2. `nimble` chooses. It leaves Claude only with confidence 0.6, or 0.8 for the local model, which gets the files the prompt names and nothing else of the project.
3. A simple request gets Haiku, or low effort.
4. A destination with less than 20% of a window left is replaced by another one; Claude falls back to Claude Sonnet in `agy` (see `RULES.md`).

Claude, Codex and agy read and write the Cartographer KB when a request needs it (connected with `cartographer connect --agents codex,antigravity`); the local model does not. What they read goes to that vendor. Headless calls may write pages and log entries without asking; deleting, moving, secrets and artifacts are not granted. Each write is a commit in the KB.

Claude is called without the other MCP servers and writing tools, which cut a minimal call from about 46,000 to 8,500 tokens; `--full` brings them back. On a follow-up that looks like a different task, a line suggests `/new`.

On 2026-12-24, first prompts only: 26 past sessions, then adjusted on those same prompts, so take the result as optimistic.

## Conversations

```powershell
node mognet.mjs ask --to codex "why does this test fail?"
```

```powershell
node mognet.mjs ask "and how would you fix it?"
```

The first prompt names the destination (`--to claude|codex|agy|local`, optionally `--model`); the following ones stay in that conversation, with that model, until `--to` names another. Switching back resumes the earlier one. `session` lists them with the command that opens each in its own CLI; `new` forgets them. State is in `~/.mognet/session.json`.

## Writing files

A conversation is read-only until the user allows writing (the KB is the exception, see above). When a prompt looks like a request to change files, mognet asks before calling the model; the answer holds for that conversation until `new`, `/write off` or `--read-only`.

```powershell
node mognet.mjs ask --write "fix the bug in calc.js"
```

`--write` is the permission given in advance. It is enough only in a git repository, off `main` and with no uncommitted changes, and not for Codex; otherwise the question is asked, and without a terminal nothing is sent. In `chat`, `/write on` allows it too. Models edit files; commit and push stay with the user. The local model cannot write.

| | Write outside the folder | Commands and tests |
|---|---|---|
| Claude | refused | only with `--full` and the user's own permissions |
| agy | refused | refused |
| Codex | **possible**: seen on this PC with the `unelevated` Windows sandbox | run by Codex |

## Requirements

Windows, Node 22 or later, and the CLIs to be used, each logged in by its own means: Claude Code, Codex, Antigravity (`agy`). Ollama with `gemma4:12b` for local work and `nimble` for routing. No API keys.

## Development

```powershell
node --test
```

CI runs the same on Windows. It calls no model and no vendor CLI, so it needs no key and spends no quota. `main` takes pull requests only, merged by squash.

## Routing rules

[RULES.md](RULES.md): limits and rules for using Claude through `agy`.

## Routing measurements, 2026-12-24

34 prompts written and labelled by Claude, four destinations (Claude, Codex, Gemini, local), RTX 5070 Ti 16 GB.

| | nimble | gemma4:12b |
|---|---|---|
| Correct | 32/34 | 32/34 |
| Median time, warm | 83 ms | 275 ms |
| First call | 34 s | 9 s |
| Tokens per decision (local) | 281 | 141 |

On 161 real prompts from past Claude Code sessions both did badly: nimble would have moved 46 away from Claude, 38 of them wrongly; gemma4 87, 73 wrongly. Short follow-ups cannot be routed from their text alone.

The share of past Claude Code usage that could have moved elsewhere was judged by hand: 5.6% for stand-alone requests, 10.9% adding git chores and document translation. It is weighted by API price ratios, excludes subagents, and is not the quota formula, which is not public.

## License

[MIT](LICENSE)
