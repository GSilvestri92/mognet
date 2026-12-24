# How mognet works

Details behind the [README](../README.md).

## Routing a first prompt

1. **Fixed rules.** Private text (written secrets, tokens, private keys, IBAN, tax code, "confidential"/"riservato") stays local. On follow-ups, or with `--to` a cloud agent, mognet asks first, and without a terminal sends nothing. A request naming both Codex and Gemini goes to Claude.
2. **`nimble`**, a local decision model, chooses. It leaves Claude only with confidence 0.6, or 0.8 for the local model, which gets the files the prompt names and nothing else of the project.
3. **Difficulty.** `nimble` also says whether the request is simple, normal or hard, and that chooses the model (`MODELS` in [config.mjs](../config.mjs)). With confidence under 0.6 it counts as normal. It applies to `--to` and to fallbacks as well; an open conversation keeps its model.
4. **Quota.** A destination with less than 20% of a window left is replaced by another one; Claude falls back to Claude in `agy` (see [RULES.md](../RULES.md)). If no destination has 20% left, mognet uses the one with the most left; with nothing left anywhere, it stops.
5. **Quota about to expire is used first.** When another suitable destination has a weekly window that resets within 48 hours with at least 50% left, and at least 20% in every window, the request goes there. This applies only when `nimble` was sure and the request changes no files. A request for Gemini can move to Claude, not to Codex. The hook never takes a prompt away from Claude for this reason.

Claude is called without the other MCP servers and writing tools, which cut a minimal call from about 46,000 to 8,500 tokens; `--full` brings them back.

Quota is read from `claude -p /usage`, `codex app-server` (`account/rateLimits/read`) and `agy usage`. No model is called.

## Conversations

Conversations, write consent and auto mode belong to the folder where mognet is run; another folder starts its own. Follow-ups stay with the model of the first prompt until `--to` names another destination. Switching back resumes the earlier conversation. On a follow-up that looks like a different task, a line suggests starting over.

State is in `~/.mognet/session.json`. Local conversations are saved there in clear, without the content of attached files; `mognet new` removes them.

Unknown options are errors; `--` ends the options.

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
| Codex | **possible**: seen on Windows with the `unelevated` sandbox | run by Codex |

## The Claude Code hook

`mognet on` adds a `UserPromptSubmit` hook to Claude Code's settings and leaves the other settings alone. It moves a session's first prompt only if the router is sure (0.8). The other model's answer is shown as the hook's block message, and follow-ups in that session go to the same model.

`claude: <prompt>` sends a prompt to Claude, which gets the last exchange as context and keeps the session. `codex:`, `agy:`, `gemini:` and `local:` name another agent, even when Claude has already answered in the session:

- it gets the last exchange made through mognet, unless that was private, but not what was said with Claude;
- private text is blocked, except with `local:`;
- if it fails, nobody else answers in its place;
- it is read-only, except when `work` is on and Claude is short of quota.

Commands (`/...`), images, automatic turns and headless `claude -p` calls are never routed.

If the other model fails, Claude answers instead. Private text is not sent to Claude on failure: it is blocked with a message. The hook also warns when Claude quota is under 20%, or when the conversation passes another 150k tokens of context.

### Work when Claude is short

With `mognet work on`, when Claude has less than 20% left, the hook hands its work to the first of these with at least 20%:

1. Codex;
2. `agy`, on Gemini;
3. `agy`, on Claude.

The model depends on the difficulty. A follow-up can move the conversation to a stronger model, never to a weaker one.

With none left, the work stays with Claude. `mognet work off` applies to open conversations too.

A turn can last 30 minutes, with nothing shown until it ends. If the agent stops halfway, Claude is not started on top of its changes: write "continue" to resume.

## Cartographer KB

The setting is saved in `~/.mognet/config.json` and applies to `ask`, `chat` and the hook. The local model has no access. Changes to artifacts are never granted, nor are deleting, moving and secrets.

## The `mognet` command

`npm.cmd link` points to the clone, so changes apply at once. If PowerShell refuses to run scripts, type `mognet.cmd`, or delete `mognet.ps1` from the folder that `npm.cmd prefix -g` prints. `npm.cmd rm -g mognet` removes the command.
