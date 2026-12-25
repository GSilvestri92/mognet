# How mognet works

Details behind the [README](../README.md).

## Routing a first prompt

1. **Fixed rules.** Private text (written secrets, tokens, private keys, IBAN, tax code, "confidential"/"riservato") stays local. On follow-ups, or with `--to` a cloud agent, mognet asks first, and without a terminal sends nothing. A request naming both Codex and Gemini goes to the default destination. In the hook, one naming two other agents stays where it was typed.
2. **A local decision model** chooses: `nimble`, unless you selected another with `mognet model decision`. It leaves the default destination only with confidence 0.6, or 0.8 for the local model, which gets the files the prompt names and nothing else of the project. Work in the project, and requests for an agent that is not installed, go to the default destination: the first installed of Claude, Codex and `agy`, or the one chosen with `mognet default`.
3. **Difficulty.** The decision model also says whether the request is simple, normal or hard, and that chooses the model (`MODELS` in [src/config.mjs](../src/config.mjs)). With confidence under 0.6 it counts as normal. It applies to `--to`, to models named in the hook and to fallbacks as well; an open conversation keeps its model.
4. **Quota.** A destination with less than 20% of a window left is replaced by another one; Claude falls back to Claude in `agy` (see [RULES.md](../RULES.md)), and Gemini does when nothing else has quota. If no destination has 20% left, mognet uses the one with the most left; with nothing left anywhere, it stops.
5. **Quota about to expire is used first.** When another suitable destination has a weekly window that resets within 48 hours with at least 50% left, and at least 20% in every window, the request goes there. This applies only when the decision model was sure and the request changes no files. A request for Gemini can move to Claude, not to Codex. The hook never takes a prompt away from the program it was typed in for this reason.

Claude is called without the other MCP servers and writing tools, which cut a minimal call from about 46,000 to 8,500 tokens; `--full` brings them back. It may search the web and open pages without asking, because nobody could answer the request.

Quota is read from `claude -p /usage`, `codex app-server` (`account/rateLimits/read`) and `agy usage`. No model is called.

[Availability](../src/routing/availability.mjs) caches a vendor's windows for five minutes in `~/.mognet/quota.json`. Both routing and answer checks calculate the lowest balance and the weekly reset from the same reading. If a provider fails, the checker skips it for that check. The hook uses cached data while a separate process refreshes old entries.

## Conversations

Conversations, write consent and auto mode belong to the folder where mognet is run; another folder starts its own. Follow-ups stay with the model of the first prompt until `--to` names another destination. Switching back resumes the earlier conversation. On a follow-up that looks like a different task, a line suggests starting over.

State is in `~/.mognet/session.json`. Local conversations are saved there in clear, without the content of attached files; `mognet new` removes them.

Unknown options are errors; `--` ends the options.

## Watching activity

[Agent turns](../src/agents/agents.mjs) report status changes to [activity.mjs](../src/activity.mjs). Each turn has its own file under `~/.mognet/activity/`. It holds the folder, a label for the agent and model, and up to 20 recent events. Prompts, answers, command arguments, tool results and error details stay out of these files.

[The monitor](../src/cli/watch.mjs) polls every 750 ms and displays new events for the current folder. A running turn refreshes its file every five seconds. The next scan removes files older than 30 seconds. If an unfinished turn disappears, the monitor reports that updates stopped.

## Checking an answer

`ask --check`, or `/check` in `chat`, prints `OK` or `PROBLEMS` with the evidence.

- The checker is the other family (Claude, GPT or Gemini) whose weekly quota is about to expire, else the one with most left. It needs 20%; with none available the answer is kept and marked as not checked.
- It works read-only, in a separate conversation that is not saved. If the first model could edit files, the checker also gets the uncommitted changes.
- mognet asks before sending a local model's answer, or anything that looks private, to the checker. Without a terminal it is not sent.
- A check is a second full call, so it uses quota of the other subscription. It can be wrong too: nothing is corrected automatically.
- For `agy` the text is cut at 20,000 characters, for the others at 100,000; mognet says so when it happens.

## What agents can do when writing is allowed

| | Write outside the folder | Commands and tests |
|---|---|---|
| Claude | refused | only with `--full` and the user's own permissions |
| agy | refused; **possible** through commands with `work on` | only with `work on` |
| Codex | **possible**: seen on Windows with the `unelevated` sandbox; asked first with `work ask` | run by Codex; asked first with `work ask` |

## The hook

### In Claude Code

`mognet on claude` adds a `UserPromptSubmit` hook to Claude Code's settings and leaves the other settings alone. It moves a session's first prompt only if the router is sure (0.8). The other model's answer is shown as the hook's block message, and follow-ups in that session go to the same model.

`claude: <prompt>` sends a prompt to Claude, which gets the last exchange as context and keeps the session. `codex: <prompt>`, `gemini: <prompt>` (or `agy:`) and `local: <prompt>` ask that model at any point of a session:

- It gets the last request and answer, from Claude or from the model that was answering, and nothing else of the conversation. Follow-ups go there until `claude:`.
- A cloud model gets nothing if the prompt or that exchange looks private, and mognet says so. It says so also when it cannot read Claude's last answer.
- If the named model fails, nobody else answers in its place.
- It is read-only, except when `work` is on and Claude is short of quota. With `work ask` only Codex can write.

Commands (`/...`), images, automatic turns and headless `claude -p` calls are never routed.

If the other model fails, Claude answers instead. Private text is not sent to Claude on failure: it is blocked with a message. The hook also warns when Claude quota is under 20%, and about [long conversations](#long-conversations).

### Long conversations

[context.mjs](../src/hooks/context.mjs) shows at most one hint per prompt, to the user only:

- from 120k tokens, when the last answer is more than an hour old: Claude Code's cache has expired, so that prompt pays for the whole context again, unless Claude Code compacts it first;
- from 120k tokens, when the decision model finds with 0.7 that a prompt of at least 40 characters is a different task from the last one. It gets 3 seconds, and without an answer there is no hint;
- every further 150k tokens.

`new: <task>` works in all three programs. The note is in `~/.mognet/handover.json`, in clear, until it is used or replaced; after an hour it is no longer used. It belongs to one program and one git repository, worktrees included, or to the folder outside git. The prompt that takes it is not routed elsewhere. Prompts that start a command, name another agent or look private leave it for the next new conversation. The first request is included only in Claude Code, for transcripts under 4 MB.

### In Codex

`mognet on codex` adds the same kind of hook to `~/.codex/hooks.json`, or to the one in `CODEX_HOME`, and leaves the other hooks alone. Codex runs it only after you trust it in `/hooks`, and asks again when its definition changes.

It works as in Claude Code, with Codex in Claude's place: `codex:` instead of `claude:`, Codex answers when the other model fails, and the quota warning is about Codex. The differences:

- What the router is unsure about, and work in the project, stays with Codex whatever its quota.
- Claude answers when Codex has less than 20% left and the request is a review or an analysis, or in Gemini's place when Gemini is short or Claude's quota is about to expire.
- Every answer is read-only. `work` does not apply.
- `claude: <prompt>`, `gemini: <prompt>` (or `agy:`) and `local: <prompt>` ask that model, with the same rules, always read-only.
- Prompts that name a skill (`$name`) or a plugin are not routed.
- There are no hints about long conversations, because mognet does not read their size. `new:` works.
- Codex heads the answer with "Blocked by hook", which a hook cannot change: it means that Codex was not called. In the terminal mognet formats the answer and says whose it is; in the editor and the desktop app it stays plain text.

Codex does not tell a hook whether a person is typing. mognet reads it from the first line of the session's transcript: the CLI, the VS Code extension and the desktop app are routed; `codex exec`, subagents and other programs are not. Codex does not promise that format, so if it changes nothing is routed. Whether a prompt is the first comes from mognet's own record of the session, and from the transcript for sessions it has not seen.

If Codex runs through its background server, the hook gets that server's environment, so `MOGNET_HOOK=off` set in one shell may not reach it.

### In Antigravity

`mognet on agy` adds two plugins of its own, `mognet` and `mognet-answer`, in `~/.gemini/config/plugins`, and touches no other file. They need `agy` 1.6.1 or later; tried with 1.6.4.

It works as in Codex, with Gemini in Codex's place: `gemini:` (or `agy:`) returns to Gemini, every answer is read-only, and `work` does not apply. `claude:`, `codex:` and `local:` ask that model. The differences:

- **Private text gets at most 25 seconds.** `agy` gives this kind of hook 30 seconds, then sends the prompt to Gemini. So mognet refuses the prompt when the local model is slower, for example while it loads: try again.
- Private text answered by the local model never enters the conversation. Any other prompt sent elsewhere stays in it, without its answer: Gemini reads it at its next turn, and with `gemini:` it also gets the last exchange.
- `agy` shows the answer as an error, with a warning sign, which a hook cannot change. mognet formats it and says whose it is.
- The quota warning is about the models in use: Gemini, or Claude in `agy`.
- Each prompt waits about half a second more, because mognet reads the command line of the `agy` that started the hook to tell whether a person is typing. `agy -p`, `agy acp`, the shared server, the desktop app and the IDE are not routed.

### Work when Claude is short

With `mognet work on`, when Claude has less than 20% left, the hook hands its work to the first of these with at least 20%:

1. Codex;
2. `agy`, on Gemini;
3. `agy`, on Claude.

The model depends on the difficulty. A follow-up can move the conversation to a stronger model, never to a weaker one.

Delegated agents are told to push, open or merge pull requests, or publish only when you explicitly ask, and then to go ahead without a second confirmation. This instruction is part of their prompt. Each CLI still controls which commands can run, and with `work ask` such commands also go through the approval window.

With none left, the work stays with Claude. `mognet work off` applies to open conversations too.

A turn can last 30 minutes. Run `mognet watch` in another terminal in the same folder to see progress while the hook waits for the answer. If the agent stops halfway, Claude is not started on top of its changes: write "continue" to resume.

### Approving commands

With `mognet work ask` the work goes through `codex app-server`, which stops and waits for an answer; `codex exec` cannot. OpenAI marks it as experimental. Codex runs with the `untrusted` policy, which asks for every command, and mognet decides which requests reach you.

- **Not asked:** edits to files inside the folder, and a single plain read of it (`Get-Content`, `Get-ChildItem`, `Select-String`, `rg`, `git status`, `git diff`, `git log`; on macOS and Linux `cat`, `ls`, `pwd`, `head`, `tail`, `wc`, `grep`, `rg` and the same git commands). Pipes, variables and paths outside the folder make it a question.
- **Never remembered:** commands that mention push, merge, publish, deploy, release or `gh`. This goes by words, so a script that publishes under another name can be remembered.
- **Refused without asking:** requests from MCP servers, and any other kind of request.
- Rules you saved in Codex itself (`~/.codex/rules`) still apply, and can allow commands without a question. mognet adds none.
- The 30 minutes of a turn include the time spent waiting for you.

## Cartographer KB

The setting is saved in `~/.mognet/config.json` and applies to `ask`, `chat` and the hook. The local model has no access. Changes to artifacts are never granted, nor are deleting, moving and secrets.

## The `mognet` command

`npm link` points to the clone, so changes apply at once. If PowerShell refuses to run scripts, type `mognet.cmd`, or delete `mognet.ps1` from the folder that `npm.cmd prefix -g` prints. `npm rm -g mognet` removes the command.
