# Code Mode measurement

Task: Find every note tagged urgent that has at least one open high-priority task. Pin each of those notes and add the tag review to it. Return the list sorted by note id, each item as id, title and openHighTasks (the number of open high-priority tasks).

Expected answer: 5 notes (n_006, n_012, n_015, n_027, n_036). Both methods do the same task on the same data and make 24 upstream tool calls (1 list, 13 task lookups, 5 pins, 5 tags = 24 expected).

Tokenizer: o200k_base via js-tiktoken (approximation; not the Claude tokenizer). Counts are an approximation. Both methods below are scripted baselines, not a live model.

## Headline

- Tool-definition tokens the model carries from turn 1: **2,797** (classic, all 17 tools) versus **239** (search and execute).
- Model turns for the same task: classic **4** (everything batched) to **25** (one call at a time), Code Mode **3**.

## Scripted baseline

| Metric | Classic (direct tool calls) | Code Mode (search and execute) |
|---|---:|---:|
| Tool-definition tokens | 2,797 | 239 |
| Tokens of the model's tool calls | 448 | 229 |
| Tokens of results shown to the model | 5,128 | 1,697 |
| Cumulative input tokens across turns (no prompt caching) | 22,974 | 4,394 |
| Upstream tool calls | 24 | 24 |
| Model turns (fewest) | 4 | 3 |
| Model turns (one call per turn) | 25 | 3 |
| Answer correct | yes | yes |
| Final store state correct | yes | yes |

## Tool-definition tokens as the number of tools grows

| Tools | Classic | Code Mode |
|---:|---:|---:|
| 17 | 2,797 | 239 |
| 50 | 6,641 | 239 |
| 100 | 12,465 | 239 |
| 200 | 24,116 | 239 |

Tools beyond the first 17 are do-nothing filler tools with realistic descriptions, used only for this table.

## Assumptions and caveats

- Token counts use the o200k_base tokenizer from js-tiktoken. This is an approximation, not the Claude tokenizer, so absolute numbers differ from what a vendor reports; ratios and trends are the claim.
- Both methods are scripted baselines, not a model. Classic: one list call, then 13 lookups in parallel, then 10 changes in parallel, then the answer. Code Mode: one search call, one execute call, then the answer. A real model may take more or fewer steps.
- Definition tokens are the raw JSON of the tools/list array. Clients may render definitions differently, and some defer them (for example Claude Code's tool search), which lowers the classic cost in practice.
- Cumulative input tokens add up the whole context at each model turn, using the batched (fewest-turns) schedule, which is the most favorable schedule for classic. Prompt caching is not modeled, and the system prompt is excluded from both methods.
- Tool results are counted as the text content a server returns. Structured content, which duplicates it, is not counted.
- Same task, same seed data and a fresh demo server for every run. Both methods must give the same answer and leave the same final state, or the comparison is marked INVALID.

Generated 2026-12-14T14:48:05.595Z.
