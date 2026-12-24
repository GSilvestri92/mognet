# Routing rules: Claude through Antigravity (`agy`)

`agy` serves Claude Sonnet 5.5 and Opus 5.5 on the Google quota, not on the Claude subscription.

## Rules

1. **Separate pool.** Claude in `agy` has its own 5-hour and weekly limits ("Claude and GPT models"), apart from Gemini and from Claude Code. Sonnet and Opus share it.
2. **Name the model.** Claude is used only with `--model claude-sonnet-5-5-<effort>` or `claude-opus-5-5-<effort>`.
3. **Sonnet by default**, Opus only for requests judged hard. Opus uses the quota twice as fast for the same input.
4. **Check the quota first** with `agy usage` (no model call). Check the weekly limit too: it holds only two full 5-hour windows.
5. **Few large tasks, not many small ones.** Every call carries about 16,600 tokens of `agy` instructions and tools.
6. **Estimate before sending**, as a percentage of the 5-hour window (halve it for the weekly one):

   | | Sonnet | Opus |
   |---|---|---|
   | Per 10,000 input tokens | 0.8% | 1.6% |
   | Per 10,000 output tokens (not measured) | 4% | 8% |
   | Smallest call, nothing cached | 1.6% | 3.2% (derived) |

   Add the 16,600 tokens of overhead to the input. Do not send a task that exceeds what is left.
7. **No paid overage.** Keep "Use AI Credits" (`useG1Credits`) off. When the quota is gone, wait for the reset or use another destination.

## Where the numbers come from

Measured on 2026-12-24 with `agy` 1.6.3, a few calls, reading `remaining_fraction` from `agy usage --json` before and after.

| Call | Uncached input | Cached input | 5-hour window used |
|---|---|---|---|
| Sonnet, minimal | 16,614 | 0 | 1.63% |
| Sonnet, long input | 58,860 | 9,813 | 4.85% |
| Opus, long input | 58,972 | 9,813 | 9.73% |

- Full 5-hour window: about 1.2M input tokens on Sonnet, 0.6M on Opus (about $2.50 at API list price). The week is twice that.
- The output figures are derived from the API price ratio (output 5 times input). No long output was measured.
- Google publishes no absolute limits and can change them: measure again if the estimates drift.
- The plan behind these numbers was not verified.
