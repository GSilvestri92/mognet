<p align="center">
  <img src="assets/banner.svg" alt="mognet: a moogle courier delivering requests to Claude, Codex, Gemini and a local model" width="100%">
</p>

<p align="center">
  <a href="https://github.com/GSilvestri92/mognet/actions/workflows/test.yml"><img src="https://github.com/GSilvestri92/mognet/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows-lightgrey" alt="Windows">
  <img src="https://img.shields.io/badge/dependencies-none-brightgreen" alt="No dependencies">
</p>

# mognet

<img src="assets/icon.png" alt="A moogle in a postman cap holding a sealed letter" width="128" align="right">

mognet splits work across the Claude, ChatGPT and Google subscriptions you already pay for, plus a local Ollama model. Every vendor is used only through its own CLI and login: no token is read or copied, and no API key is needed.

It takes its name from the moogles' mail network in Final Fantasy IX: every request is a letter. This project is not affiliated with Square Enix.

## How it works

<img src="assets/routing.svg" alt="A first prompt passes fixed rules, a local decision model and a quota check, then reaches Claude, Codex, Gemini or the local model" width="100%">

The router runs once, on the first prompt of a conversation.

<img src="assets/conversation.svg" alt="Follow-ups stay with the same model and session; changing files asks [y/N] by default, or proceeds directly with --auto" width="100%">

After that the conversation stays where it is, and stays read-only until you allow writing (or opt in to auto mode with `--auto` / `/auto on`).

## Quick start

Check [Requirements](#requirements) first.

```powershell
git clone https://github.com/GSilvestri92/mognet
```

```powershell
cd mognet
```

```powershell
node mognet.mjs doctor
```

`doctor` checks logins, API keys that would cause billing, and the Ollama context length.

To type `mognet` from any folder instead of `node mognet.mjs`, link it once from the clone:

```powershell
npm.cmd link
```

The command runs this clone, so changes apply at once. If PowerShell says that running scripts is disabled, type `mognet.cmd`, or delete `mognet.ps1` from the folder that `npm.cmd prefix -g` prints. `npm.cmd rm -g mognet` removes the command.

```powershell
node mognet.mjs chat
```

mognet runs only when asked: `ask` and `chat` use it for that request, and Claude Code, Codex and agy keep working on their own. The one automatic part is the Claude Code hook, off until [turned on](#on-and-off).

## Quota and settings

```powershell
node mognet.mjs quota
```

Remaining quota of Claude Code (`claude -p /usage`), Codex (`codex app-server`, `account/rateLimits/read`) and Antigravity (`agy usage`). No model is called.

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

`on` installs a Claude Code hook, `off` removes it, `status` says which. Off is the normal state.

When `on`, prompts can be sent to OpenAI (Codex) and Google (`agy`) without asking each time. The hook routes the first prompt of each new session before Claude runs: if the router is sure (0.8) that another destination fits, Claude is not called. The other model answers read-only, unless [`work`](#work-when-claude-is-short) is on, and its answer is shown in place of Claude's (as the hook's block message). Follow-ups in that session go to the same model.

Starting a prompt with `claude: <prompt>` sends it to Claude, which gets the last exchange as context and keeps the session. Any request to change files does the same, unless [another agent may take over](#work-when-claude-is-short). Commands (`/...`), images, automatic turns and headless `claude -p` calls are never routed.

If the other model fails, Claude answers instead. Private text is not sent to Claude on failure: it is blocked with a message. It still warns when Claude quota is under 20%, or when the conversation passes another 150k tokens of context. `MOGNET_HOOK=off` disables the hook for one shell.

### Work when Claude is short

<img src="assets/handover.svg" alt="With work on: Claude does the work while it has 20% of its quota; otherwise Codex does it, then agy; with nobody left it stays with Claude" width="100%">

```powershell
node mognet.mjs work on
```

Off by default. When Claude has less than 20% left, the hook hands the work meant for Claude to the first of these with at least 20%, with file editing and commands:

1. Codex, on `gpt-6.3-astra` at high effort (low for simple requests);
2. `agy`, on `gemini-4-neon-high`;
3. `agy`, on `claude-sonnet-5-5-high`.

With none left, the work stays with Claude.

This is standing permission. mognet does not ask each time, not even on `main` or with uncommitted changes, and the agents [can also write outside the folder](#writing-files). They are told not to push, merge or publish, but nothing enforces it. It applies only in git repositories and never to private text. `work off` withdraws it, also for open conversations; `work` alone shows the setting. Without it, a prompt moved away from Claude is answered read-only.

A turn can last 30 minutes, with nothing shown until it ends. If the agent stops halfway, Claude is not started on top of its changes: write "continue" to resume.

## Automatic routing

```powershell
node mognet.mjs route "<prompt>"
```

`route` only shows the choice. `chat` (which takes `--auto` and `--read-only`) runs an interactive loop: the first prompt is routed, and follow-ups stay in the same conversation. Inside `chat`, `/new` starts over, `/to <name> <prompt>` forces a destination, `/check` [checks the last answer](#checking-an-answer), `/write` and `/auto` take only `on` or `off`, and `/exit` leaves.

1. Fixed rules: private text (written secrets, tokens, private keys, IBAN, tax code, "confidential"/"riservato") stays local on the first prompt. On follow-ups or with `--to` a cloud agent, mognet asks first, and without a terminal sends nothing. Detection is by pattern, so it can miss some. A request naming both Codex and Gemini goes to Claude.
2. `nimble` chooses. It leaves Claude only with confidence 0.6, or 0.8 for the local model, which gets the files the prompt names and nothing else of the project.
3. A simple request gets Haiku, or low effort.
4. A destination with less than 20% of a window left is replaced by another one; Claude falls back to Claude Sonnet in `agy` (see [RULES.md](RULES.md)). If no destination has 20% left, mognet uses the one with the most left; with nothing left anywhere, mognet stops.
5. Quota about to expire is used first: when another suitable destination has a weekly window that resets within 48 hours with at least 50% left, and at least 20% in every window, the request goes there. This applies only when `nimble` was sure and the request changes no files. A request for Gemini can move to Claude, not to Codex. The hook never takes a prompt away from Claude for this reason.

Claude is called without the other MCP servers and writing tools, which cut a minimal call from about 46,000 to 8,500 tokens; `--full` brings them back. On a follow-up that looks like a different task, a line suggests `/new`.

## Conversations

```powershell
node mognet.mjs ask --to codex "why does this test fail?"
```

```powershell
node mognet.mjs ask "and how would you fix it?"
```

Conversations, write consent and auto mode belong to the folder where mognet is run; another folder starts its own. The first prompt names the destination (`--to claude|codex|agy|local`, optionally `--model`); follow-ups stay in that conversation, with that model, until `--to` names another. Switching back resumes the earlier one.

Unknown options are errors; `--` ends the options. `session` lists the current folder's conversations with the command that opens each in its own CLI; `new` forgets that folder's conversations. State is in `~/.mognet/session.json`. Local conversations are saved there in clear, without the content of attached files; `new` removes them.

## Checking an answer

```powershell
node mognet.mjs ask --check "why does this test fail?"
```

`--check` has a model of another family (Claude, GPT or Gemini) look for mistakes in the answer. It prints `OK` or `PROBLEMS` with the evidence. In `chat`, `/check` does the same for the last answer.

- The checker is the other family whose weekly quota is about to expire, else the one with most left. It needs 20%; with none available the answer is kept and marked as not checked.
- It works read-only, in a separate conversation that is not saved. If the first model could edit files, the checker also gets the uncommitted changes.
- mognet asks before sending a local model's answer, or anything that looks private, to the checker. Without a terminal it is not sent.
- A check is a second full call, so it uses quota of the other subscription. It can be wrong too: nothing is corrected automatically.
- For `agy` the text is cut at 20,000 characters, for the others at 100,000; mognet says so when it happens.

## Writing files

A conversation is read-only until the user allows writing (an [optional KB](#optional-cartographer-kb) set to `write` is the exception). When a prompt looks like a request to change files, mognet asks before calling the model; the answer holds for that folder's conversation until `new`, `/write off` or `--read-only`.

```powershell
node mognet.mjs ask --write "fix the bug in calc.js"
```

`--write` is the permission given in advance. It is enough only in a git repository, off `main` and with no uncommitted changes. `--write` never suffices for Codex: Codex always asks, and without a terminal nothing is sent. In `chat`, `/write on` and `/write off` toggle writing (`/write` takes only `on` or `off`). Models edit files; commit and push stay with the user. The local model cannot write.

To allow file edits without prompting each time, opt in with `--auto` (in `ask` or `chat`) or `/auto on` / `/auto off` inside `chat` (`/auto` takes only `on` or `off`). Auto mode does not ask before editing files, not even for Codex. Sticky read-only remains the default, and commit and push still stay with the user.

| | Write outside the folder | Commands and tests |
|---|---|---|
| Claude | refused | only with `--full` and the user's own permissions |
| agy | refused; **possible** through commands with [`work on`](#work-when-claude-is-short) | only with `work on` |
| Codex | **possible**: seen on this PC with the `unelevated` Windows sandbox | run by Codex |

## Optional: Cartographer KB

[Cartographer](https://github.com/BeppeTemp/cartographer) is a shared, git-backed wiki maintained by AI agents. mognet does not need it. If you use it, Claude, Codex and agy can consult it when called through mognet. Off is the default.

Connect it once:

```powershell
cartographer connect --agents codex,antigravity
```

Then choose what the agents may do:

```powershell
node mognet.mjs kb read
```

| | Granted without asking |
|---|---|
| `kb off` | nothing |
| `kb read` | search and read pages |
| `kb write` | also create and edit pages and add log entries; each write is a commit in the KB |

Deleting, moving, secrets and changes to artifacts are never granted. What an agent reads goes to its vendor. The local model has no access. `kb` alone shows the setting, which is saved in `~/.mognet/config.json` and applies to `ask`, `chat` and the hook.

## Requirements

Windows, Node 22 or later, and the CLIs to be used, each logged in by its own means: Claude Code, Codex, Antigravity (`agy`). Ollama with `gemma4:12b` for local work and `nimble` for routing. No API keys.

## Development

```powershell
node --test
```

CI runs the same on Windows. It calls no model and no vendor CLI, so it needs no key and spends no quota. `main` takes pull requests only, merged by squash.

## Routing rules and measurements

- [RULES.md](RULES.md): limits and rules for using Claude through `agy`.
- [docs/measurements.md](docs/measurements.md): routing measurements from 2026-12-24.

## License

[MIT](LICENSE)
