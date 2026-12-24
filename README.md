<p align="center">
  <img src="assets/banner.svg" alt="mognet: a moogle courier delivering requests to Claude, Codex, Gemini and a local model" width="100%">
</p>

<p align="center">
  <a href="https://github.com/GSilvestri92/mognet/actions/workflows/test.yml"><img src="https://github.com/GSilvestri92/mognet/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows, macOS and Linux">
  <img src="https://img.shields.io/badge/dependencies-none-brightgreen" alt="No dependencies">
</p>

# mognet

<img src="assets/icon.png" alt="A moogle in a postman cap holding a sealed letter" width="128" align="right">

mognet splits work across the Claude, ChatGPT and Google subscriptions you already pay for, plus a local Ollama model. One of the three is enough. Every vendor is used only through its own CLI and login: no token is read or copied, and no API key is needed.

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

A doubtful difficulty counts as normal. `--model` overrides the choice, and the table is `MODELS` in [src/config.mjs](src/config.mjs).

The router runs once, on the first prompt of a conversation. Follow-ups stay with the same model and session.

<img src="assets/conversation.svg" alt="Follow-ups stay with the same model and session, /new starts over. For file changes: read-only, ask [y/N] (the default) or auto-write. Commit and push stay with the user" width="100%">

mognet runs only when you call it. The one automatic part is the [hook for Claude Code, Codex and Antigravity](#hook-for-claude-code-codex-and-antigravity), off by default.

## Requirements

| | What for | Needed |
|---|---|---|
| Node 22 or later, on Windows, macOS or Linux | Running mognet | Yes |
| [Ollama](https://ollama.com/download) 0.35.0 or later, running | Hosting the models below on this computer | Yes |
| A **decision model** in Ollama | Choosing the destination and the difficulty of each request | Yes |
| Claude Code, logged in with a subscription | A destination | At least one of these three |
| Codex, logged in with ChatGPT | A destination | At least one of these three |
| Antigravity (`agy`), logged in with Google | A destination | At least one of these three |
| A **local model** in Ollama | Answering on this computer: private text and small text tasks | Optional |

Without a working decision model nothing is routed: apart from private text, requests go to the default destination unless you name another.

The **default destination** gets work in the project and whatever the router is unsure about. It is the first one installed, in the order of the table. To choose another:

```powershell
mognet default codex
```

Agents that are not installed are left out of routing, fallbacks and checks.

## Install

### 1. mognet

```powershell
git clone https://github.com/GSilvestri92/mognet
```

```powershell
cd mognet
```

```powershell
npm link
```

`npm link` makes `mognet` available in every folder; without it, type `node mognet.mjs` from the clone instead. If PowerShell says that running scripts is disabled, type `npm.cmd link` and `mognet.cmd`. If npm on macOS or Linux lacks the permission to write its global folder, choose one of yours with `npm config set prefix ~/.local`.

### 2. The decision model

The default is [`nimble`](https://ollama.com/library/nimble) (9.5 GB):

```powershell
ollama pull nimble
```

To use another one, download it and select it:

```powershell
mognet model decision <name>
```

It must be one of Ollama's [decision models](https://ollama.com/search?c=decision): `ollama show <name>` lists `decision` among its capabilities. An ordinary chat model such as `gemma4:12b` does not work. mognet's thresholds were measured with `nimble` only, so another model may route differently: try it with `mognet route "<prompt>"`.

### 3. The local model (optional)

The default is `gemma4:12b` (8 GB):

```powershell
ollama pull gemma4:12b
```

Any chat model that fits your GPU can take its place:

```powershell
mognet model local <name>
```

If you do not want one:

```powershell
mognet model local off
```

Small text tasks then go to the default destination, and private text is not sent anywhere on its own.

mognet refuses Ollama's `:cloud` models in both roles, because they run on Ollama's servers.

### 4. Check

```powershell
mognet doctor
```

It checks the logins of the agents you have, API keys that would cause billing, Ollama, and that both models are installed and can do their job.

## Commands

`<...>` is a value you supply, `[...]` is optional, `a|b` means one of the two.

| Command | What it does |
|---|---|
| `mognet ask [options] "<prompt>"` | Sends one prompt and prints the answer. The next `ask` in the same folder continues the conversation |
| `mognet chat [--auto\|--read-only]` | Interactive conversation |
| `mognet route "<prompt>"` | Shows where a prompt would go, without sending it |
| `mognet session` | Lists this folder's conversations and how to open each in its own CLI |
| `mognet watch` | Shows live activity from mognet turns in this folder, including those delegated by a hook |
| `mognet new` | Forgets this folder's conversations |
| `mognet quota` | Shows the quota left on each subscription. Same as `mognet` alone |
| `mognet doctor` | Checks the setup |
| `mognet default [claude\|codex\|agy]` | Chooses the [default destination](#requirements). Alone, shows it |
| `mognet model [decision <name>\|local <name>\|local off]` | Chooses the Ollama model that [routes requests](#2-the-decision-model), or the one that [answers locally](#3-the-local-model-optional). Alone, shows both |
| `mognet context <tokens>` | Sets the Ollama context length, for example `65536`. Restart Ollama afterwards. On macOS it lasts until the next restart; on Linux it shows the steps, which need administrator rights |
| `mognet on\|off [claude\|codex\|agy]` | Installs or removes the [hook](#hook-for-claude-code-codex-and-antigravity). Without a name, in the program of the default destination |
| `mognet status [claude\|codex\|agy]` | Shows where the hook is on. Without a name, all three |
| `mognet work [on\|ask\|off]` | Lets the hook give work to Codex or agy [when Claude is short of quota](#work-when-claude-is-short), or to Codex alone with your approval. Alone, shows the setting |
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
- **Codex can write outside the folder**: seen on Windows with the `unelevated` sandbox. Claude and agy are refused, except agy with `work on`. With `work ask` you are asked first.
- The local model cannot write.

## Private text

Prompts with secrets, tokens, private keys, IBAN, tax codes or the words "confidential"/"riservato" go to the local model. mognet asks before sending such text to a cloud agent. Detection is by pattern, so it can miss some.

## Hook for Claude Code, Codex and Antigravity

```powershell
mognet on claude
```

```powershell
mognet on codex
```

```powershell
mognet on agy
```

With the hook on, the first prompt of each new session is routed before Claude, Codex or Gemini runs. If another destination clearly fits, that model answers, read-only, and the program you typed in does not call its own. **Prompts can then reach the other vendors (Anthropic, OpenAI, Google) without asking each time.**

- Codex skips the hook until you approve it: type `/hooks` in Codex and trust it.
- In Antigravity it works in the terminal (`agy`), not in the desktop app or the IDE.
- Start a prompt with `claude:` in Claude Code, `codex:` in Codex, or `gemini:` in `agy`, to keep it there.
- To choose who answers, at any point, start a prompt with the name of another one: `claude:`, `codex:`, `gemini:` (or `agy:`) or `local:`. That model also gets the last question and answer, and follow-ups go there too.
- To move to a new conversation with only the essentials, type `new: <task>`: [it costs no model call](#start-over-with-the-essentials).
- A prompt that stays where you typed it is answered by the model of that session: the hook cannot change it.
- Requests to change files stay where you typed them, unless `work` is on in Claude Code.
- `mognet off claude`, `mognet off codex` or `mognet off agy` removes the hook. `$env:MOGNET_HOOK = "off"` (`export MOGNET_HOOK=off` on macOS and Linux) disables it in one shell.

### Start over with the essentials

Every step of a conversation reads all of it again, so a long one uses more quota for the same work. The hook tells you when a conversation of 120,000 tokens or more seems to move to a new task or resumes after an hour. It only informs you: the prompt goes on.

1. Type `new: <task>`. The prompt is stopped, and mognet saves the first and the last request, the last answer, the git status and the task. No model is called.
2. Type `/clear` in Claude Code, or open a new conversation in the same project, within an hour.
3. Write anything, even `go`: the first prompt takes the note along, once.

Private text is left out of the note, and only the program you typed in gets it. Opening a new conversation has a cost too: under about 120,000 tokens it rarely pays off ([measurements](docs/measurements.md#context)).

### Watch delegated work

`mognet ask` and `mognet chat` show activity as it arrives on the terminal's stderr, while answers go to stdout. For a prompt delegated by a hook, open another terminal tab in the same folder and run `mognet watch` (or `node mognet.mjs watch` from the clone). Press Ctrl+C to stop watching.

The monitor follows concurrent turns and shows the destination, model, elapsed time and reported activity, such as a tool call or a pending approval. Each CLI decides which events it emits. The local status files contain activity labels and session metadata, with prompts, tool arguments, tool results and answer text excluded.

### Work when Claude is short

```powershell
mognet work on
```

<img src="assets/handover.svg" alt="Priority list: the first with at least 20% quota left does the work, Claude, then Codex, then agy. If nobody has 20%, it stays with Claude" width="100%">

It needs the hook in Claude Code, and does not apply to Codex sessions. When Claude has less than 20% of its quota left, Codex or agy does the work in its place.

**This is standing permission to edit files and run commands**, without asking, even on `main` or with uncommitted changes, and possibly outside the folder. The agents are told to push, open or merge pull requests, or publish only when you explicitly ask, but nothing enforces it. It applies only in git repositories and never to private text. `mognet work off` withdraws it.

To approve commands one by one instead:

```powershell
mognet work ask
```

- Only Codex does the work: if it is short of quota too, the work stays with Claude.
- A window shows each command before it runs: refuse, allow once, or allow that same command for the rest of the conversation. No answer in 5 minutes means no. On Linux the window needs `zenity`. On macOS a request too long for the window is refused.
- Commands such as `git push`, `git merge` and `gh pr create` go through command approval, with no option to remember the approval.
- It does not ask for file edits inside the folder, nor for plain reads of it such as `git status`. Files in `.git`, `.codex` and `.claude` are always asked about.
- **You approve a command, not its effects**: an approved `npm test` can do whatever the project's scripts do, outside the folder too.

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
