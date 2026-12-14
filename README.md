# Code Mode, rolled locally

A small, self-contained example of **Code Mode** for MCP, built to run on your own machine with no cloud account and no API keys.

With ordinary MCP, the agent is shown every tool's definition up front and calls tools one at a time, and every intermediate result passes through the model. With Code Mode the agent sees only two tools:

- `search` finds functions in your connected MCP servers and returns their TypeScript signatures.
- `execute` runs TypeScript the model wrote, in a sandbox with **no permissions**. The code calls your MCP tools as typed async functions, and **only the final result** comes back to the model.

MCP stays underneath. The servers you already use are unchanged; this harness is an MCP server to your agent and an MCP client to them.

```mermaid
flowchart LR
  A[Agent: Claude Code, etc.] -- "search / execute" --> H[Harness: MCP server]
  H -- "runs model-written TypeScript" --> S[Deno sandbox, zero permissions]
  S -- "typed calls over a JSON bridge" --> H
  H -- "MCP client" --> U1[Your MCP server 1]
  H -- "MCP client" --> U2[Your MCP server 2]
```

## What is in here

| Path | What it is |
|---|---|
| `src/` | The harness: catalog and TypeScript generation, search, sandbox, MCP server and client |
| `src/demo_server/` | A small notes-and-tasks MCP server (17 tools, deterministic seed data, with delete tools) used as the demo |
| `src/measure.ts` | Measures tool-definition tokens, turns and result tokens for classic MCP versus Code Mode on one task |
| `tests/` | A test suite (`deno task test`), including the sandbox security tests |
| `docs/spec.md` | The design spec the code and tests were written from, with implementation notes at the end |
| `docs/run-the-comparison.md` | How to run the same task in a real agent (Claude Code) and record the results |
| `examples/` | A harness config for the demo server, and the task prompt |
| `results/` | The scripted measurement output |

## Requirements

- **Deno 2.x** (developed on 2.9.8). Install: see the official guide at https://docs.deno.com/runtime/getting_started/installation/ (for example `curl -fsSL https://deno.land/install.sh | sh` on macOS or Linux).
- No other install step. Dependencies (the MCP SDK and a tokenizer) are pinned in `deno.json` and `deno.lock` and are fetched by Deno on first run.
- To drive it with a real agent: any MCP client that can start a stdio server. The runbook uses Claude Code.

## Quickstart

```bash
git clone <this repository> code-mode-local
cd code-mode-local

deno task test        # run all tests
deno task check       # type-check
deno task lint
deno task measure     # offline measurement, writes results/measurement.json and .md
```

### Run the demo server on its own

```bash
deno task demo-server          # an MCP server on stdio with the 17 demo tools
```

### Run the Code Mode harness over the demo server

```bash
deno task harness --config examples/code-mode.config.json
```

This starts an MCP server on stdio that exposes only `search` and `execute`. In the config, `${CONFIG_DIR}` stands for the folder holding the config file. To put your own servers behind it, add them to `upstreams` (each has a `name`, `command`, optional `args` and `env`). Only the environment variables you list in an upstream's `env` reach that server, plus the small default set the MCP SDK passes (such as `PATH`).

### Add it to Claude Code

Claude Code's documented syntax for a local stdio server is `claude mcp add --transport stdio <name> -- <command> [args...]` (https://code.claude.com/docs/en/mcp). From the repository folder:

```bash
claude mcp add --transport stdio code-mode -- \
  deno run --no-prompt --allow-env --allow-read --allow-run=deno \
  "$PWD/src/main.ts" --config "$PWD/examples/code-mode.config.json"
```

Then ask something like: *Find every note tagged urgent that has at least one open high-priority task, pin each of them and add the tag review.* Remove it again with `claude mcp remove code-mode`.

## The measured numbers

`deno task measure` prints and saves approximate token counts (the o200k_base tokenizer, which is **not** Claude's tokenizer, so treat absolute numbers as approximate and ratios as the claim). The task is the same for both methods and makes the same 24 upstream calls; the expected answer is 5 notes (n_006, n_012, n_015, n_027, n_036).

| | Classic (17 tools loaded) | Code Mode |
|---|---:|---:|
| Tool-definition tokens | 2,797 | 239 |
| Model turns (scripted) | 4 to 25 | 3 |
| Tokens of results shown to the model | 5,128 | 1,697 |

And as the number of tools grows (filler tools, definitions only):

| Tools | Classic definition tokens | Code Mode |
|---:|---:|---:|
| 17 | 2,797 | 239 |
| 50 | 6,641 | 239 |
| 100 | 12,465 | 239 |
| 200 | 24,116 | 239 |

These are **scripted baselines**, not a live model. Some clients already defer tool definitions (Claude Code's tool search is on by default), which narrows the definition-token gap in practice. That is why `docs/run-the-comparison.md` has three arms, so you can measure it yourself.

## Security: what the sandbox does and does not do

- Model-written code runs in a separate Deno process started with **no permissions** (no network, file, environment, subprocess or FFI access), a heap limit, a time limit and output caps. The tests try to break out of each of those.
- The code can only reach the world through the tools you connected. If a tool can delete things, the code can call it. The demo has `delete_note` and `delete_task` on purpose, to show this. Decide which tools to put behind the harness.
- This is a teaching example, not a hardened multi-tenant sandbox. Read `docs/spec.md` section 7 before using it for anything that matters.

## License

MIT. See `LICENSE`.
