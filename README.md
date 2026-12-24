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

<img src="assets/routing.svg" alt="Three checks in order (fixed rules, the local decision model nimble, quota), then one of four destinations: Claude, Codex, Gemini through agy, or the local model" width="100%">

The model depends on how hard the request looks, on whichever subscription it goes to:

| | Simple | Normal | Hard |
|---|---|---|---|
| Claude | Haiku | Sonnet | Opus |
| Codex | GPT-6 Luna | GPT-6.2 Sol | GPT-6.3 Astra |
| Gemini (`agy`) | Hydrogen | Neon | Carbon |
| Claude in `agy`, as a fallback | Sonnet, low effort | Sonnet | Opus |

A doubtful difficulty counts as normal. `--model` overrides the choice, and the table is `MODELS` in [config.mjs](config.mjs).

The router runs once, on the first prompt of a conversation. Follow-ups stay with the same model and session.

<img src="assets/conversation.svg" alt="Follow-ups stay with the same model and session, /new starts over. For file changes: read-only, ask [y/N] (the default) or auto-write. Commit and push stay with the user" width="100%">

mognet runs only when you call it. The one automatic part is the [Claude Code hook](#claude-code-hook), off by default.

## Install

You need Windows, Node 22 or later, and the CLIs you want to use, each already logged in: Claude Code, Codex, Antigravity (`agy`). Local work needs Ollama with `gemma4:12b`, and routing needs `nimble`.

```powershell
git clone https://github.com/GSilvestri92/mognet
```

```powershell
cd mognet
```

```powershell
npm.cmd link
```

```powershell
mognet doctor
```

`npm.cmd link` makes `mognet` available in every folder; without it, type `node mognet.mjs` from the clone instead. `doctor` checks logins, API keys that would cause billing, and the Ollama context length. If PowerShell says that running scripts is disabled, type `mognet.cmd`.

## Commands

`<...>` is a value you supply, `[...]` is optional, `a|b` means one of the two.

| Command | What it does |
|---|---|
| `mognet ask [options] "<prompt>"` | Sends one prompt and prints the answer. The next `ask` in the same folder continues the conversation |
| `mognet chat [--auto\|--read-only]` | Interactive conversation |
| `mognet route "<prompt>"` | Shows where a prompt would go, without sending it |
| `mognet session` | Lists this folder's conversations and how to open each in its own CLI |
| `mognet new` | Forgets this folder's conversations |
| `mognet quota` | Shows the quota left on each subscription. Same as `mognet` alone |
| `mognet doctor` | Checks the setup |
| `mognet context <tokens>` | Sets the Ollama context length, for example `65536`. Restart Ollama afterwards |
| `mognet on` / `mognet off` / `mognet status` | Installs, removes or shows the [Claude Code hook](#claude-code-hook) |
| `mognet work [on\|off]` | Lets the hook give work to Codex or agy [when Claude is short of quota](#work-when-claude-is-short). Alone, shows the setting |
| `mognet kb [off\|read\|write]` | Sets access to the optional [Cartographer KB](#cartographer-kb-optional). Alone, shows the setting |

### Options of `ask`

| Option | Effect |
|---|---|
| `--to claude\|codex\|agy\|local` | Chooses the destination instead of the router |
| `--model <name>` | Chooses the model |
| `--new` | Starts over |
| `--check` | Has a model of another family look for mistakes in the answer |
| `--write` | Allows file edits, [with some limits](#writing-files) |
| `--auto` | Allows file edits without asking, until turned off |
| `--read-only` | Withdraws the permission to edit files |
| `--full` | Gives Claude back its MCP servers and all its tools (a larger, costlier call) |

```powershell
mognet ask --to codex "why does this test fail?"
```

```powershell
mognet ask --check "and how would you fix it?"
```

### Inside `chat`

| Command | Effect |
|---|---|
| `/to <destination> <prompt>` | Sends the prompt to `claude`, `codex`, `agy` or `local` |
| `/check` | Has another model check the last answer |
| `/write on\|off` | Allows file edits in this conversation, or withdraws the permission: mognet then asks again |
| `/auto on\|off` | Turns editing without asking on or off |
| `/new` | Starts over |
| `/exit` | Leaves |

## Writing files

Conversations are read-only until you allow writing. When a prompt looks like a request to change files, mognet asks first, and your answer holds for that conversation.

- `--write` skips the question only in a git repository, off `main` and with no uncommitted changes. For Codex, mognet asks anyway.
- `--auto` never asks, not even for Codex.
- Commit and push stay with you.
- **Codex can write outside the folder**: seen on Windows with the `unelevated` sandbox. Claude and agy are refused, except agy with `work on`.
- The local model cannot write.

## Private text

Prompts with secrets, tokens, private keys, IBAN, tax codes or the words "confidential"/"riservato" go to the local model. mognet asks before sending such text to a cloud agent. Detection is by pattern, so it can miss some.

## Claude Code hook

```powershell
mognet on
```

With the hook on, the first prompt of each new Claude Code session is routed before Claude runs. If another destination clearly fits, that model answers, read-only, and Claude is not called. **Prompts can then reach OpenAI and Google without asking each time.**

- Start a prompt with `codex:`, `agy:` (or `gemini:`) or `local:` to choose who answers, at any point of a session. Follow-ups go there too.
- Start a prompt with `claude:` to send it, or to go back, to Claude. Claude answers with the model of your session: the hook cannot change it.
- Requests to change files go to Claude, unless `work` is on.
- `mognet off` removes the hook. `$env:MOGNET_HOOK = "off"` disables it in one shell.

### Work when Claude is short

```powershell
mognet work on
```

<img src="assets/handover.svg" alt="Priority list: the first with at least 20% quota left does the work, Claude, then Codex, then agy. If nobody has 20%, it stays with Claude" width="100%">

It needs the hook. When Claude has less than 20% of its quota left, Codex or agy does the work in its place.

**This is standing permission to edit files and run commands**, without asking, even on `main` or with uncommitted changes, and possibly outside the folder. The agents are told not to push, merge or publish, but nothing enforces it. It applies only in git repositories and never to private text. `mognet work off` withdraws it.

## Cartographer KB (optional)

Claude, Codex and agy can consult a [Cartographer](https://github.com/BeppeTemp/cartographer) wiki when called through mognet. Connect it, then choose the access:

```powershell
cartographer connect --agents codex,antigravity
```

```powershell
mognet kb read
```

`read` allows searching and reading. `write` also allows creating and editing pages, each a commit in the KB, even when the conversation is read-only. Deleting, moving and secrets are never granted. What an agent reads goes to its vendor.

## More

- [docs/how-it-works.md](docs/how-it-works.md): routing rules, checks, hook and handover in detail.
- [RULES.md](RULES.md): limits and rules for using Claude through `agy`.
- [docs/measurements.md](docs/measurements.md): routing measurements from 2026-12-24.

To run the tests, which call no model and spend no quota: `node --test`. `main` takes pull requests only.

## License

[MIT](LICENSE)
