# Run the agent comparison yourself

The numbers from `deno task measure` come from a script, not a model. This runbook measures the same task with a real agent, Claude Code, in three setups ("arms"), three runs each, so you can see what actually happens on your own plan. It uses part of your plan's usage allowance: nine short runs.

Nothing here needs an API key. Claude Code uses your subscription login.

## The three arms

| Arm | Name in files | Servers loaded | Tool definitions | Set by |
|---|---|---|---|---|
| 1 | `classic` | the demo server (17 tools) | all 17 loaded up front | `ENABLE_TOOL_SEARCH=false` |
| 2 | `classic-deferred` | the demo server (17 tools) | Claude Code's default: definitions deferred, found on demand with tool search | variable unset |
| 3 | `codemode` | the Code Mode harness (`search`, `execute`) in front of the same demo server | 2 loaded up front | `ENABLE_TOOL_SEARCH=false` |

Arm 3 sets `ENABLE_TOOL_SEARCH=false` on purpose, so its two small definitions are loaded the same way as arm 1's seventeen and the only difference is the number of tools. Otherwise a tool-search step would add turns that have nothing to do with Code Mode. Arm 2 shows what a Claude Code user gets by default today. If you want a fourth arm, run `codemode` with the variable unset (copy `scripts/run-arm.sh`, replace the `export ENABLE_TOOL_SEARCH=false` on its `codemode` line with `unset ENABLE_TOOL_SEARCH`) and note that it is an extra.

Meaning of the variable, from the docs: unset means tool search is on and MCP tool definitions are deferred; `false` loads every definition up front; `auto` and `auto:N` switch on search only once definitions pass a share of the context window. See https://code.claude.com/docs/en/agent-sdk/tool-search and https://code.claude.com/docs/en/mcp.

## One-time setup

1. Install Deno and Claude Code, and sign in to Claude Code with your subscription. Check with `deno --version` and `claude --version`. Write the Claude Code version down; it goes in every result row.
2. From the repository folder, run the tests once so you know the baseline is healthy:

   ```bash
   deno task test
   ```

3. Generate the two MCP config files with absolute paths for your machine. They are git-ignored.

   ```bash
   deno task claude-configs
   ```

   This writes `results/claude-configs/classic.mcp.json` (the demo server, named `notes-demo`) and `results/claude-configs/codemode.mcp.json` (the harness, named `code-mode`).

4. Close other Claude Code sessions and turn off anything that adds MCP servers or large prompts to every session, or note it as a confound. The script runs Claude Code from an empty scratch folder with `--strict-mcp-config`, which skips every MCP server except the one it is given.

## The task (same prompt in every arm)

The prompt is in `examples/task-prompt.txt`:

> Find every note tagged urgent that has at least one open high-priority task. Pin each of those notes and add the tag review to it. Return the list sorted by note id, each item as id, title and openHighTasks (the number of open high-priority tasks).

Do not add hints about tool names. Expected answer: exactly these five notes, each with one open high-priority task.

| id | title | openHighTasks |
|---|---|---:|
| n_006 | Note 006: Reading | 1 |
| n_012 | Note 012: Travel | 1 |
| n_015 | Note 015: Garden | 1 |
| n_027 | Note 027: Recipe | 1 |
| n_036 | Note 036: Travel | 1 |

The scripted baseline makes 24 upstream tool calls (1 list, 13 task lookups, 5 pins, 5 tags). The demo server's data lives in memory and starts fresh every time Claude Code starts the server, so **every run must be a new `claude` process** (the script does this). Never reuse a session between runs: the notes would already be pinned and tagged.

## Doing the runs

Run each arm three times. Alternate the arms rather than doing all of one arm first, so a busy hour or a model update does not land on one arm:

```bash
for n in 1 2 3; do
  scripts/run-arm.sh classic "$n"
  scripts/run-arm.sh classic-deferred "$n"
  scripts/run-arm.sh codemode "$n"
done
```

`scripts/run-arm.sh <arm> <n>` does this, using only flags from the Claude Code docs:

```bash
claude -p "<contents of examples/task-prompt.txt>" \
  --strict-mcp-config --mcp-config <results/claude-configs/classic.mcp.json or codemode.mcp.json> \
  --max-turns 40 \
  --output-format stream-json --verbose \
  --allowedTools "mcp__notes-demo__*"        # arm 3: "mcp__code-mode__*"
```

- `-p` runs one prompt non-interactively (print mode). `--output-format stream-json --verbose` writes every event as a line of JSON. `--max-turns` stops a runaway run (print mode only). `--strict-mcp-config` with `--mcp-config` loads only the servers in the file. `--allowedTools` pre-approves the tools of that server so no permission prompt waits for you; `mcp__<server>__*` matches every tool of one MCP server. Docs: https://code.claude.com/docs/en/cli-reference, https://code.claude.com/docs/en/headless, https://code.claude.com/docs/en/permissions.
- Output goes to `results/runs/<arm>-<n>.jsonl`, and the wall time in seconds to `results/runs/<arm>-<n>.seconds`. The folder is git-ignored because the files contain local paths.
- If a run stops on a permission prompt or an error, read the file, note it, and rerun it as the same run number. If it ends because it hit `--max-turns`, record that as an incorrect run with a note rather than raising the limit mid-experiment.
- In arm 2, if Claude Code asks permission for its tool-search step, allow it and note that in the run's notes.

### Optional: the definitions baseline in an interactive session

Print mode does not show the context breakdown. For each arm, once, start an interactive session and run `/context` **before** typing the task, then write down the MCP tools line:

```bash
ENABLE_TOOL_SEARCH=false claude --strict-mcp-config --mcp-config results/claude-configs/classic.mcp.json     # arm 1
claude --strict-mcp-config --mcp-config results/claude-configs/classic.mcp.json                              # arm 2
ENABLE_TOOL_SEARCH=false claude --strict-mcp-config --mcp-config results/claude-configs/codemode.mcp.json    # arm 3
```

`/context` shows what is filling the context window (https://code.claude.com/docs/en/commands). This is the closest real counterpart of the scripted "tool-definition tokens" number. Note the Claude Code version and model shown. Use `/mcp` to confirm that only the one server is connected.

## What to record

For each of the nine runs:

| Column | Meaning | Where it comes from |
|---|---|---|
| mode | `classic`, `classic-deferred` or `codemode` | the arm |
| run | 1, 2, 3 | the loop |
| client, client_version | `claude-code` and its version | `claude --version` |
| model_turns | model turns used | the final `result` event's `num_turns` |
| tool_calls | tool calls made | count of `tool_use` blocks in the file |
| answer_correct | `yes` only if the list is exactly the five notes above | the helper checks the ids; confirm titles and counts by eye |
| wall_seconds | start to finish | `.seconds` file |
| input / cache_creation / cache_read / output tokens | usage in the final `result` event | the file |
| cost_usd | `total_cost_usd` in the final `result` event | the file; a client-side estimate, not your bill (https://code.claude.com/docs/en/headless) |
| source, notes | where numbers came from; anything odd | by hand |

Let the helper fill most of it in. It reads the files and prints CSV rows; anything it cannot find is left blank for you to fill in from the file:

```bash
deno task summarize --client-version "$(claude --version | head -1)" results/runs/*.jsonl > results/observed-runs.csv
```

(`--client-version` takes just the version number, so trim the output of `claude --version` if it prints more than that.) A blank template is in `results/runs-template.csv`. Open the CSV in a spreadsheet, fix blanks, and check that every `answer_correct` is right.

Token numbers: add input, cache creation, cache read and output yourself if you want one total, and say which you used. Prompt caching means a total of "input" alone understates the context. Keep the four columns separate when reporting.

### Results table to fill in (medians over 3 runs)

| Arm | Runs correct | Model turns (median, min to max) | Tool calls (median) | Wall seconds (median) | Definitions in `/context` (tokens) | Notes |
|---|---|---|---|---|---|---|
| 1 classic (all definitions up front) | _ of 3 | | | | | |
| 2 classic-deferred (tool search, default) | _ of 3 | | | | | |
| 3 codemode (search + execute) | _ of 3 | | | | | |

## Feeding the real runs back into the measurement

```bash
deno task observed results/observed-runs.csv        # writes results/observed.json
deno task measure --observed results/observed.json  # adds an "observed" section to results/measurement.md
```

The measurement report keeps the scripted numbers and the observed numbers apart and labels each. The CSV can hold more columns than the report uses (tokens, cost, time); those stay in the CSV.

## Keeping it fair

- Same prompt, same data, same Claude Code version and model in all nine runs. Do not change the harness or the demo between runs.
- Answers vary from run to run. That is why there are three per arm; report the range, not only the median, and do not call a one-turn difference a result.
- Report failures as failures. If Code Mode gets the answer wrong twice, that is a finding.
- The scripted numbers are an approximation (o200k tokenizer, scripted turns). The observed numbers are the ones to trust for what an agent really does.
- Your results apply to this task and this tiny catalog of 17 tools. The gap grows with the number of tools (see the scaling table in `results/measurement.md`); to test that, add `"--filler-tools", "100"` to the demo server's args in both config files and repeat.

## Sources

- Claude Code MCP: https://code.claude.com/docs/en/mcp
- Tool search and `ENABLE_TOOL_SEARCH`: https://code.claude.com/docs/en/agent-sdk/tool-search
- CLI flags (`-p`, `--mcp-config`, `--strict-mcp-config`, `--max-turns`, `--allowedTools`, `--output-format`): https://code.claude.com/docs/en/cli-reference
- Print mode and structured output: https://code.claude.com/docs/en/headless
- Permission rules, including `mcp__<server>__*`: https://code.claude.com/docs/en/permissions
- `/context`, `/usage`: https://code.claude.com/docs/en/commands and https://code.claude.com/docs/en/costs

Checked against those pages on December 14, 2026. Claude Code changes quickly; if a flag has changed, trust the current docs and update this file.
