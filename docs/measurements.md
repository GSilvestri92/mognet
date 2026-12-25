# Routing measurements, 2026-12-24

34 prompts written and labelled by Claude, four destinations (Claude, Codex, Gemini, local), RTX 5070 Ti 16 GB.

| | nimble | gemma4:12b |
|---|---|---|
| Correct | 32/34 | 32/34 |
| Median time, warm | 83 ms | 275 ms |
| First call | 34 s | 9 s |
| Tokens per decision (local) | 281 | 141 |

On 161 real prompts from past Claude Code sessions both did badly: nimble would have moved 46 away from Claude, 38 of them wrongly; gemma4 87, 73 wrongly. Short follow-ups cannot be routed from their text alone.

First prompts only: 26 past sessions were tested on 2026-12-24, then the router was adjusted on those same prompts. No figure was recorded for that run, so take the result as optimistic.

The share of past Claude Code usage that could have moved elsewhere was judged by hand: 5.6% for stand-alone requests, 10.9% adding git chores and document translation. It is weighted by API price ratios, excludes subagents, and is not the quota formula, which is not public.

## Difficulty

27 prompts written and labelled by Claude, nine per level, asked to `nimble` on 2026-12-24.

| Label | Agreed | The others |
|---|---|---|
| simple | 5/9 (4 with confidence 0.6 or more) | normal |
| normal | 9/9 | |
| hard | 7/9 | normal |

No simple request was judged hard, and no hard one simple. The yes/no question used before ("is this simple?") gave 0.94 to "fix the bug in calc.js" and 0.09 to "fix the typo in the README". The sample is small and was not taken from real use.

Codex credits per million output tokens, from OpenAI's rate card on the same day: Astra 1,000, Sol 250, Luna 12.5.

## Context

72 Claude Code sessions from one computer, 2026-11-18 to 2026-12-24, weighted by API price ratios (cached input 0.1, cache write 1.25 or 2, output 5), without weighting the models. This is not the quota formula, and the rows overlap.

| Part of the usage | Share |
|---|---|
| The context a session starts with, read again at every step | 41% |
| Context above 100,000 tokens | 35% |
| Writing the cache again after more than an hour (17 times) | 6% |

A session started with 88,000 tokens (median), which cost as much as 61,000 uncached ones. Compared with going on, a new conversation therefore pays for itself after about 10 steps at 150,000 tokens, 6 at 200,000 and 3 at 300,000. The median session had 19 steps. No large rewrite was seen after a pause between 5 and 60 minutes.

`nimble` was asked on 2026-12-24 whether a prompt starts a new task, given the one before it:

| Threshold | Same session | First prompt of another session |
|---|---|---|
| 0.85 | 5/98 | 10/47 |
| 0.7 | 8/98 | 18/47 |
| 0.5 | 27/98 | 27/47 |

The pairs were not labelled: some prompts in the same session were new tasks, and some new sessions went on with the same one. At 0.7 it misses many, but the few it reported and that were read were mostly right.
