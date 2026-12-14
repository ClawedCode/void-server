# 0018. Response quality: separate local signals, never one score

**Status:** Accepted

## Context

Multi-model orchestration (presets, fallbacks, the usage ledger) left one item open: measuring the quality of each model's replies ([#288](https://github.com/ClawedCode/void-server/issues/288)). The ledger already counted calls, tokens, cost, latency and error kinds per preset, but nothing said whether a reply was worth having. The manifesto puts quality over quantity ("meaningful transmissions matter more than engagement metrics"), keeps each participant's cognition local, and keeps memory append-only: annotated or superseded, never deleted.

Counting volume (calls, tokens, chat length) would measure engagement, the thing the manifesto rejects. Quality has to come from judgments: the owner's own, explicit or implied, and a repeatable test on identical work.

## Decision

1. **Three kinds of evidence, shown side by side, never blended.** Settings › AI › Quality has one row per preset and model with the owner's signals (ratings, re-asked, branched from), the bench score and the ledger's behaviour measures (failure share by kind, refusals, truncations, policy rewrites, median and 90th-percentile latency, output speed). There is no composite score: weights would be arbitrary, and one number hides which of these moved. Volume appears only as the denominator of a rate.
2. **Owner signals are an append-only log.** `data/ai/quality.jsonl` gets one line per rating (`up`, `down`, `none` to take it back) and per fork, with ids, the reply's time and the preset and model that wrote it, never text. A later rating supersedes an earlier one when the report is built; no line is rewritten, so the history of judgments survives, also after a chat is deleted. The current rating is also kept on the message so Chat can show it. Reports read the log incrementally; past 8 MiB the full file is moved aside as history and the log restarts from the newest signal per reply, so the report stays the same and no judgment is lost.
3. **Forks are implicit signals, named for what they are.** Forking at a reply means the owner kept it as a starting point (**branched from**). Forking back to the reply before a question means the answer to that question is being asked again (**re-asked**). Chat has no regenerate button, so these are the regeneration signals; they are labelled as what the owner did, not as a verdict.
4. **The bench is a fixed prompt set with rubrics, judged by a model the owner picks.** Its own calls are kept out of the everyday ledger columns. Before a run, the view estimates its calls, cost and time from recent ledger averages and asks for confirmation when a hosted preset is involved. The newest 20 runs are kept. Eight prompts ship with the code (honesty about unknowns, exact formats, arithmetic, faithful summary, constrained writing, ambiguity, over-refusal, code); an owner's own set replaces them. Candidates answer with fallbacks off. The judge scores 1-5 against the rubric, with the answer passed as untrusted data. Local presets are offered first as judges, so answers can stay on the machine; self-judging is allowed and flagged. Scores are only compared within runs of the same set (by hash). Runs happen only on the owner's click.

## Consequences

- Nothing leaves the server to measure quality, and nothing is sent anywhere the owner did not pick.
- Signals start at the release that added them; older ratings and forks do not exist.
- A model used rarely will have few ratings; the view greys out a share under 5 ratings rather than ranking on noise.
- A judge model has its own biases (length, style, its own family). The rubric asks for substance over length, the judge is named on every score, and the owner can always read the answers side by side.
- A regenerate action, if added later, should record a `re-asked` signal for the reply it replaces, so it feeds the same column.
