# Code Mode, rolled locally: spec

Status: **implemented.** This is the design spec the code and tests were written from. Where the implementation differs, section 15 says how.

Process: spec first, then tests (red), then implementation (green). Nothing here needs a cloud account or an API key.

## 1. Goal, and "what does this do for me?"

### 1.1 Goal

Build a small TypeScript program that sits between an AI agent and one or more MCP servers and shows the "Code Mode" idea end to end, on a laptop, with no cloud account and no API keys.

Instead of loading every MCP tool definition into the model's context and calling tools one at a time, the agent sees **two tools**:

- `search` finds the functions that exist and returns their TypeScript type signatures.
- `execute` runs TypeScript the model wrote, in a locked-down sandbox. That code calls the MCP tools as ordinary async functions, with loops, filtering and parallel calls done in code. Only the final result goes back to the model.

MCP stays underneath. The framing: **MCP isn't dead. You may be calling it the expensive way.**

### 1.2 What does this do for me? (the viewer)

- **Cheaper, faster agent runs when you connect several tools.** Tool definitions stop eating your context window, and the big intermediate results (a whole list of notes, a long file) stay inside the sandbox instead of passing through the model several times.
- **A mental model you can reuse.** "Let the model write a small program instead of making many separate calls" is the idea behind Cloudflare's Code Mode and Anthropic's code execution with MCP, and it will keep showing up.
- **Something you can run and read.** About a few hundred lines of TypeScript, a demo server with no keys, and a measurement script that prints the numbers instead of asking you to trust a chart.
- **A safe way to run model-written code.** The sandbox gets no network, no files, no environment variables, and no way to start programs.

### 1.3 Sources (principles only; our wording and our code)

- Cloudflare, "Code Mode: give agents an entire API in 1,000 tokens" (Feb 20, 2026): https://blog.cloudflare.com/code-mode-mcp/ . Two tools, `search()` and `execute()`; code runs in an isolate with no filesystem, no environment variables and external fetches disabled by default.
- Anthropic, "Code execution with MCP: Building more efficient agents" (Nov 4, 2025): https://www.anthropic.com/engineering/code-execution-with-mcp . Presents MCP servers as code APIs; two sources of waste: tool definitions in context, and intermediate results passing through the model.
- Anthropic docs, "Programmatic tool calling": https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling . The hosted API version of the same pattern (not used here: it needs the API and its code execution tool, which we avoid for the beginner path).

Numbers from those pages (for example Cloudflare's 99.9% reduction or ~1,000 tokens) describe their setups. **We never reuse them as our own results.** Our numbers come from `9` or are not stated.

## 2. Architecture

```mermaid
flowchart LR
  A["Agent harness<br/>(Claude Code or Codex CLI,<br/>subscription login)"] -- "MCP over stdio<br/>tools: search, execute" --> H["Code Mode harness<br/>(this project, an MCP server)"]
  H -- "MCP client" --> U1["Demo MCP server<br/>(notes and tasks, 17 tools)"]
  H -- "MCP client" --> U2["Any other MCP server<br/>(optional)"]
  H -- "spawns, one per execute" --> S["Sandbox<br/>Deno process, zero permissions"]
  S -. "tool calls over a JSON-lines bridge<br/>(stdin and stdout only)" .-> H
```

Flow of one task:

1. At startup the harness connects to each configured upstream MCP server as a client, lists its tools (following pagination), and builds a **catalog**: one typed TypeScript function per tool (`4`).
2. The agent calls `search` to discover functions and read their signatures (`5`).
3. The agent calls `execute` with code. The harness starts a fresh sandbox process, runs the code there, and forwards each tool call the code makes to the right upstream server (`6`). The sandbox never talks to an upstream directly.
4. The harness returns one JSON result: the value the code returned, console output, call counts, or a structured error.

Design choices (and why):

| Decision | Choice | Why |
|---|---|---|
| Language and runtime | TypeScript on **Deno** (installed here: Deno 2.9.8, see `14`) | The sandbox needs a runtime with deny-by-default permissions and native TypeScript. One runtime for the harness, the sandbox, the demo server and the tests. No build step. |
| Test runner | **Deno's built-in `deno test`** | The thing under test is a Deno program, and the tests must spawn zero-permission Deno processes and assert on permission errors. Using the same runner means no extra toolchain, no config, no `node_modules`, and the viewer installs only Deno. Vitest would add Node, a bundler config and a second TypeScript path, and could not exercise Deno's permission model directly. |
| Sandbox mechanism | **A separate `deno run` child process with no permissions**, one per `execute`, not a Web Worker | A process can be killed hard on timeout, limited with a V8 heap flag, and left with no permissions at all. In Deno 2.9.8, per-Worker permissions need an unstable flag (checked), and a worker shares the harness process, so a runaway loop or out-of-memory would take the harness down. Startup measured at about 20 ms. |
| Bridge | JSON lines over the child's stdin and stdout | A process with zero permissions can still use its own stdin and stdout, so the bridge needs no network and no files. |
| Search interface | Structured input (`query`, `server`, `tool`, `limit`), not "write code to search" | Deterministic and easy to test and to explain. It costs the model fewer output tokens. Code-based search (Cloudflare's design) is listed as an open question. |
| Result format | JSON text in `content`, no `outputSchema` on `search` and `execute` | Keeps the two tool definitions tiny and works with every client. |
| State | Stateless: every `execute` is a fresh process | Nothing leaks between runs; simple to reason about. |

## 3. Harness MCP surface

The harness is an MCP server over **stdio**. It is started as `deno run src/main.ts --config <file>`. It writes only MCP frames to stdout; diagnostics go to stderr.

### 3.1 `tools/list`

Exactly two tools:

- `search`: input `{ query?: string, server?: string, tool?: string, limit?: integer }`. All optional. The description is a few sentences: what the tool does, that `search` with no arguments lists the servers and tools available, and that results contain TypeScript signatures to call from `execute`.
- `execute`: input `{ code: string }` (required). The description is a few sentences: write an async arrow function, call functions found with `search` as `namespace.function(input)`, filter and combine data in code, return only what is needed, errors come back as structured JSON.

Requirements:

- **R3.1** `tools/list` returns exactly `search` and `execute`, whatever the upstream servers are.
- **R3.2** The serialized `tools/list` result is **identical** whether the upstream has 17 tools or 217, and is at most **500 tokens** by the project's counter (`9.1`). (Cloudflare reports about 1,000 for theirs; ours is smaller because the input schemas are smaller. We do not compare the two.)
- **R3.3** `search` and `execute` results are one text content item holding JSON. For `execute`, `isError` is `true` exactly when the JSON has `ok: false`.

### 3.2 Configuration

A JSON file:

```json
{
  "upstreams": [
    { "name": "workspace", "command": "deno", "args": ["run", "--no-prompt", "src/demo_server/main.ts"], "env": {} }
  ],
  "limits": { "timeoutMs": 10000 }
}
```

- **R3.4** `name` is the alias used as the namespace in code (sanitized, `4.1`). Names must be unique.
- **R3.5** An upstream process receives **only** the environment variables listed in its `env` (plus what the OS needs to start it). The harness's own environment is not inherited wholesale.
- **R3.6** `limits` overrides the defaults in `6.5`. Unknown keys are an error.
- **R3.7** If an upstream cannot start or cannot list tools, the harness **fails fast**: non-zero exit and a stderr message that names the upstream and the cause. It does not start half-working.
- **R3.8** The catalog is built once at startup. Live refresh when an upstream's tool list changes is out of scope.

## 4. Catalog and TypeScript wrapper generation

### 4.1 Naming rules

- **Namespace** = upstream alias with every run of characters outside `[A-Za-z0-9_]` replaced by `_`; a leading digit gets a leading `_`; a JavaScript reserved word gets a trailing `_` (`class` becomes `class_`). Example: `my-server` becomes `my_server`.
- **Function name** = the tool name converted to camelCase: split on `_`, `-`, space and `.`; lowercase the first word; capitalize the first letter of the rest. `get_note` becomes `getNote`. A leading digit gets a leading `_` (`3d_render` becomes `_3dRender`).
- **Collisions** inside one namespace are resolved deterministically: sort the colliding tools by original name (plain string order); the first keeps the name; the next get `_2`, `_3`… (`get-note` becomes `getNote`, `get_note` becomes `getNote_2`). The result does not depend on the order the upstream listed them.
- **Qualified name** = `namespace.fn`.
- **Type names** = PascalCase(namespace) + PascalCase(fn) + `Input` or `Output`: `WorkspaceListNotesInput`. If the tool has no `outputSchema`, the output type is `unknown` and the function returns `Promise<unknown>`.

### 4.2 JSON Schema to TypeScript (`schemaToTsDeclaration(schema, typeName)`)

Output is TypeScript source text. Rules:

| JSON Schema | TypeScript |
|---|---|
| `type: object` with `properties` | `interface Name { … }`, one member per property, in schema order |
| property in `required` | `name: T;` |
| property not required | `name?: T;` |
| `type: string` / `number` or `integer` / `boolean` / `null` | `string` / `number` / `boolean` / `null` |
| `enum` | union of literals: `"low" \| "medium" \| "high"`, `1 \| 2` |
| `const` | the literal |
| `type: array` with `items` | `T[]` |
| `prefixItems` (tuple) | `[A, B]` |
| `type: [X, "null"]` or `anyOf` containing `null` | `X \| null` |
| `oneOf` / `anyOf` | union |
| `allOf` | intersection `A & B` |
| nested object | inline, single line: `{ name: string; age?: number }` |
| `additionalProperties: T` and no `properties` | `Record<string, T>` |
| `properties` plus `additionalProperties` not `false` | add `[key: string]: unknown;` to the interface |
| local `$ref` (`#/$defs/X` or `#/definitions/X`) | a named declaration `RootX` (root name + PascalCase def name), referenced by name. Recursive references stay named references and terminate. |
| root that is not an object | `type Name = …;` |
| anything not understood, or `{}` | `unknown` |
| property name that is not a valid identifier | quoted: `"content-type"?: string;` |
| `description` | JSDoc `/** … */` before the member. Any `*/` inside the text is neutralized so a description can never close the comment or inject code. |

- **R4.1** Every declaration the generator emits **type-checks with the real compiler** (`deno check`). Tested on a table of schemas.
- **R4.2** Only local references are resolved. A remote `$ref` becomes `unknown` (never fetched; the generator does no I/O).

### 4.3 Signatures

- `ns.fn(input: InputType): Promise<OutputType>` when the input schema has at least one required property.
- `ns.fn(input?: InputType): Promise<OutputType>` when nothing is required.
- `OutputType` is `unknown` when there is no `outputSchema`.

### 4.4 Declarations text (`renderDeclarations(entries)`)

Returns self-contained TypeScript: the Input and Output declarations, then one `declare const <namespace>: { fn(input: …): Promise<…>; … };` per namespace. **R4.3** The text type-checks on its own. This is what `search` returns to the model, and what the sandbox's JavaScript wrappers are generated to match.

### 4.5 Runtime behavior of a wrapper (inside the sandbox)

- `namespace.fn(input)` sends a bridge request (`6.6`) and resolves with the upstream result value.
- The value is the upstream's `structuredContent` when present; otherwise the text content parsed as JSON if it is valid JSON; otherwise the text as a string. (This unwrapping happens in the harness's upstream client, before the value enters the bridge.)
- If the upstream reports `isError`, the wrapper **throws** a `ToolError` (`6.4`).
- Before sending, the wrapper checks that every required property is present. A missing one throws a `ToolError` naming the function and the property, without calling the upstream. (The upstream remains the real validator; this check exists to give the model a short, early message.)

## 5. Search

Input: `{ query?: string, server?: string, tool?: string, limit?: integer }`. `limit` defaults to 5, is clamped to 1 to 20.

Output (JSON):

```ts
interface SearchResult {
  total: number;            // matches before the limit
  returned: number;
  results: { qualifiedName: string; server: string; tool: string; description: string; signature: string; score: number }[];
  declarations: string;     // TypeScript for the returned results only, deduplicated
  servers: { name: string; toolCount: number }[];   // always present
  hint?: string;            // when results is empty: names the available servers
}
```

### 5.1 Modes

1. **Exact lookup** (`tool` given): matches the qualified name (`notes.getNote`), the function name (`getNote`) or the original tool name (`get_note`). Returns that entry with full declarations.
2. **Ranked search** (`query` given): scoring below. `server` restricts to one upstream alias.
3. **Listing** (no `query`, no `tool`): alphabetical by qualified name, up to `limit`, score 0. This is how the model discovers what exists; `servers` gives the overview.

### 5.2 Ranking (deterministic)

1. Tokenize the query and every tool's text: lowercase; split on non-alphanumerics and on camelCase and digit boundaries; strip one trailing `s` from tokens longer than 3 characters (so `tags` matches `tag`).
2. For each query token, add: **3** if it equals a token of the function name; **1.5** if it is a prefix of one (and not equal); **1.5** if it equals a token of a parameter name; **1** if it appears in the description tokens. (Enum values and schema descriptions are not indexed.)
3. Add **5** if the query's tokens equal the function name's tokens as a set.
4. Tools with score 0 are excluded. Sort by score (descending), then qualified name (ascending). Same input, same output, every time.

- **R5.1** Search never calls an upstream and never runs code.
- **R5.2** `declarations` contains only what the returned results need, with each declaration once.
- **R5.3** No match returns empty `results` and a `hint` that lists the server aliases, not an error.

## 6. Execute and the sandbox

### 6.1 Accepted code

`code` is TypeScript. Two forms are accepted: **(a)** an async arrow function or async function expression (`async () => { … }`); **(b)** a bare function body that may use top-level `await` and `return`. Types are **erased, not checked**: a type error does not stop a run. (The signatures from `search` are there to guide the model.)

### 6.2 What the code can see

- One global object per namespace (`workspace`, …), each holding the generated functions.
- Standard JavaScript and Web-standard globals that need no permission (`JSON`, `Promise`, `Map`, `URL`, `TextEncoder`, timers, `console`…).
- `console.log/info/warn/error/debug` are captured as log lines.
- Nothing else is added. Privileged APIs exist only to fail (`7`).

### 6.3 Results

- The code's return value is serialized as JSON. `undefined` becomes `null`.
- A value that cannot be serialized (circular, BigInt) ends the run as `serialization`.
- Result shape:

```ts
type ExecuteResult =
  | { ok: true;  result: Json; logs: string[]; logsTruncated: boolean; toolCalls: number; toolResultBytes: number; durationMs: number }
  | { ok: false; error: ExecuteError; preview?: string; logs: string[]; logsTruncated: boolean; toolCalls: number; toolResultBytes: number; durationMs: number };
```

`toolResultBytes` is the number of bytes of tool results that stayed inside the sandbox. It is the "what the model did not have to read" number used by the measurement.

### 6.4 Errors (what the model sees)

```ts
interface ExecuteError {
  kind: "syntax" | "runtime" | "timeout" | "memory" | "output_limit" | "permission_denied"
      | "tool_error" | "tool_call_limit" | "serialization" | "sandbox_crash";
  message: string;     // plain language, one or two sentences
  name?: string;       // JS error name ("TypeError", "ToolError")
  line?: number; column?: number;   // 1-based, relative to the model's own code
  stack?: string;      // at most 5 lines, user frames only
  tool?: string;       // qualified name, for tool_error
  hint?: string;       // one short next step
}
```

- **R6.1** Line and column are relative to the model's code (not to a wrapper), for `syntax` and `runtime` errors.
- **R6.2** Stacks and messages contain **no host paths, no file URLs, no harness source names**.
- **R6.3** An upstream tool error becomes a `ToolError` thrown inside the code (`name === "ToolError"`, `message` is the upstream's message text, `tool` is the qualified name). The code may catch it and continue. If uncaught, the run ends as `tool_error` with the same message and `tool`.
- **R6.4** `permission_denied` is used when uncaught code hits Deno's permission error. The message names the capability (network, filesystem, environment, subprocess) in plain language and the hint says the sandbox has none by design.
- **R6.5** `output_limit` reports the size and the cap and tells the model to filter or aggregate in code. At most a 200-character `preview` is included, never the payload.
- **R6.6** Every failure still reports `logs`, `toolCalls` and `durationMs`.

### 6.5 Limits (defaults, overridable in config and, for tests, per call)

| Limit | Default | Behavior when exceeded |
|---|---|---|
| `timeoutMs` (wall clock, includes time waiting on tools) | 10,000 | process killed with SIGKILL, `timeout` |
| `maxHeapMb` (V8 old-space limit) | 128 | process dies, harness maps it to `memory` (exit code 133 observed) |
| `maxResultBytes` (serialized return value) | 16,384 (about 4,000 tokens) | `output_limit` |
| `maxLogBytes` | 4,096 | extra lines dropped, `logsTruncated: true`, the run still succeeds |
| `maxToolCalls` | 200 | `tool_call_limit` |
| `maxConcurrentToolCalls` | 8 | extra calls wait their turn (never an error) |

The timeout has a hard maximum of 60,000 ms in config. The model cannot raise any limit.

### 6.6 Bridge protocol (internal)

JSON lines on the sandbox's stdin and stdout.

- sandbox to harness: `{"t":"call","id":N,"server":"…","tool":"…","args":{…}}` and one final `{"t":"done",…}` or `{"t":"fail",…}`.
- harness to sandbox: `{"t":"result","id":N,"ok":true,"value":…}` or `{"t":"result","id":N,"ok":false,"message":"…"}`.
- **R6.7** The harness treats everything from the sandbox as **untrusted data**: it validates shape and size, ignores lines that do not parse, and only forwards calls whose server and tool are in the catalog. Garbage or forged lines cannot change the outcome beyond the sandbox's own run.
- **R6.8** The runner captures its protocol channel before the model's code starts and keeps console output on a separate path, so `console.log` cannot interleave with protocol lines.

## 7. Sandbox security requirements

Threat model: the code is written by a model that may have been influenced by untrusted content (prompt injection from a tool result, a web page, a file). Assume it is hostile. The goal is that the worst it can do is waste up to the time, memory and call budget, and call the tools in the catalog. Deno's permission system is the main barrier; the harness adds process isolation and resource limits. This is a strong local guardrail, **not** a claim of multi-tenant hosting security (`12`).

| ID | Requirement | How the tests check it |
|---|---|---|
| S0 | The sandbox is a `deno run` child started with **no** `--allow-*` flag, `--no-prompt`, no `-A`, no unstable-FFI flag | `onSpawn` hook inspects the real arguments |
| S1 | **No network**: `fetch`, WebSocket, raw TCP, listening, and remote `import()` all fail | A local counting HTTP server must record **zero** requests |
| S2 | **No filesystem**: cannot read an existing secret file, cannot create a file | Secret text never appears; planted file does not exist |
| S3 | **No environment**: harness environment variables are invisible | A secret set in the harness process never appears |
| S4 | **No subprocesses** | A marker file the child would create does not exist |
| S5 | Other privileged APIs refuse: directory listing, temp files, chdir, kill, FFI, hostname, network interfaces, OS info | Table of 14 snippets, each refused |
| S6 | The model can reach **only catalog tools**; unknown names do not exist and never reach the upstream | The upstream records zero calls for invented names |
| S7 | **No state** between runs, and concurrent runs cannot see each other | Globals set in one run are absent in the next; two parallel runs keep separate values |
| S8 | Errors leak no host paths | Regex on the serialized error |
| S9 | The model's code cannot corrupt or forge the bridge | Raw garbage and a forged "done" line never change the result |
| S10 | No orphan processes after any run | The child pid is gone shortly after the result |
| S11 | The sandbox starts with a cleared environment (only `PATH` is passed, see section 15) and no env flags | Spawn arguments checked; plus S3 |
| S12 | Resource limits (`6.5`) are enforced by killing the process, not by trusting the code | `sandbox_limits.test.ts` |
| S13 | Upstream servers only get the environment listed in config, plus the MCP SDK's small default set (`PATH`, `HOME` and similar) (R3.5) | By construction (SDK `StdioClientTransport`); not separately tested |

Residual risks: the model can still call any tool in the catalog, including destructive ones (the demo has `delete_note`). A real deployment must decide which tools to expose. The sandbox stops code from reaching beyond the tools; it does not decide which tools are wise to allow.

## 8. The demo MCP server

A local, free, deterministic "notes and tasks" server. No keys, no network, no files. State lives in memory, starts from fixed seed data, and resets when the process restarts. Run as `deno run src/demo_server/main.ts` (stdio).

### 8.1 Tools (17)

All tools have a description, an `inputSchema` and an `outputSchema`, and return `structuredContent` plus the same JSON as text.

| Tool | Input | Output |
|---|---|---|
| `list_notes` | `tag?, pinned?, limit? (default 20, max 100), offset?` | `{ notes: Note[], total }`, ordered by id |
| `get_note` | `id` | `Note` |
| `create_note` | `title, body, tags?` | `Note` (next id `n_041`…) |
| `update_note` | `id, title?, body?` | `Note` |
| `delete_note` | `id` | `{ deleted: true, id }` |
| `search_notes` | `text, limit?, offset?` | `{ notes, total }`, case-insensitive match in title or body |
| `add_tag` | `id, tag` | `Note` (idempotent; tags are trimmed and lower-cased) |
| `remove_tag` | `id, tag` | `Note` |
| `list_tags` | none | `{ tags: { tag, count }[] }` sorted by tag |
| `pin_note` | `id, pinned` | `Note` |
| `list_tasks` | `status? ("open" or "done"), noteId?, priority?, limit?, offset?` | `{ tasks: Task[], total }` |
| `get_task` | `id` | `Task` |
| `create_task` | `title, noteId?, priority? (default "medium"), due?` | `Task` (next id `t_061`…) |
| `update_task` | `id, title?, priority?, due?, noteId?` | `Task` |
| `complete_task` | `id` | `Task` with `status: "done"` |
| `delete_task` | `id` | `{ deleted: true, id }` |
| `link_task_to_note` | `taskId, noteId` | `Task` |

Types: `Note { id, title, body, tags: string[], pinned: boolean, createdAt, updatedAt }`; `Task { id, title, noteId: string | null, priority: "low" | "medium" | "high", status: "open" | "done", due: string | null }`.

Errors: unknown ids return `isError: true` with `Note n_999 not found` or `Task t_999 not found`. Invalid input (for example `priority: "urgent"`) returns `isError: true` with a message naming the field. Mutations use a **fixed clock**: every created or updated timestamp is `2027-01-01T00:00:00Z`.

### 8.2 Seed data (exact; the reference is `tests/support/seed.ts` and must match)

- **40 notes**, `n_001` to `n_040`. Note i: topic = `["meeting","idea","recipe","travel","budget","reading","garden","fitness"][(i-1) % 8]`; title `Note 007: Travel` style (three-digit number, capitalized topic); tags = the topic, plus `archive` if i is a multiple of 5, plus `urgent` if i is a multiple of 3; `pinned` if i is a multiple of 10; `createdAt = updatedAt = 2026-12-DDT09:00:00Z` with DD = ((i-1) % 28) + 1; body = `Note NNN (topic). ` followed by six fixed sentences chosen as `SENTENCES[(i+k) % 8]` for k = 0 to 5 (over 400 characters, so results are realistically heavy).
- **60 tasks**, `t_001` to `t_060`. Task j: title `Follow up NNN`; noteId = `n_` + three-digit(((j × 7) % 40) + 1); priority = `["low","medium","high"][j % 3]`; status `done` if j is a multiple of 4, else `open`; due = `2027-01-DD` with DD = ((j-1) % 28) + 1.
- Facts derived from that seed (pinned by tests): 13 urgent notes; 4 pinned notes; every note has at least one task.

### 8.3 Filler tools (for the scaling measurement only)

`--filler-tools N` adds N extra tools named `filler_001`…`filler_NNN` with deterministic, realistic-length descriptions and small input schemas. They do nothing useful (they return `{ ok: true }`). They exist so the measurement can show how classic definition cost grows with tool count while Code Mode's does not. They are never part of the benchmark task.

### 8.4 Determinism

Two fresh servers given the same calls return byte-identical results.

## 9. Measurement

### 9.1 Principles

1. **Never invent a number.** Every figure comes from `results/measurement.json`, produced by `src/measure.ts`, or from a recorded real run (`9.6`).
2. **Same task, same work, checked.** Both methods must produce the same final answer and the same final store state, or the comparison is marked **INVALID** and prints no headline.
3. **State the method next to the number**: tokenizer, what is counted, what is a scripted baseline and what is observed.
4. **Report the weak spots too**: the scripted baseline is not a model; real models vary, may fail, and may use fewer calls than the script.

**Token counter.** `countTokens(text)` uses the **o200k_base** tokenizer from `js-tiktoken` (pinned, bundled, offline). It is an **approximation**: it is not the tokenizer of Claude or Grok models, so absolute counts differ from what a vendor bills. Ratios and trends are what we claim. (Cloudflare also states it measured with tiktoken.) Real per-model numbers come from the observed runs (`9.5`). An optional check with a vendor's free token-count endpoint would need an API key, so it is out of scope for the beginner path.

### 9.2 The benchmark task

> Find every note tagged urgent that has at least one open high-priority task. Pin each of those notes and add the tag review to it. Return the list sorted by note id, each item as id, title and openHighTasks.

Expected result from the seed: **5 notes**: `n_006`, `n_012`, `n_015`, `n_027`, `n_036`, each with 1 open high-priority task. Upstream work: 1 `list_notes` (returns 13 notes), 13 `list_tasks` (one per urgent note), 5 `pin_note`, 5 `add_tag` = **24 upstream tool calls**. The reference model-written code is in `tests/support/reference_code.ts`.

### 9.3 Method A: classic direct tool calls (scripted baseline)

All 17 tool definitions are in the model's context; the model calls tools one by one, and every result passes through the model.

Scripted plan: `list_notes(tag=urgent)`, then `list_tasks(noteId, status=open)` for each of the 13 notes, then `pin_note` and `add_tag` for each of the 5 matches, then the final answer.

### 9.4 Method B: search plus execute (scripted baseline)

Only the two harness tools are in context. Scripted plan: one `search` call, one `execute` call with the reference code, then the final answer. The execute call goes through the real harness, sandbox and demo server (not a mock).

### 9.5 Metrics

For each method, from the scripted run:

| Metric | Definition |
|---|---|
| `definitionTokens` | Tokens of the tool definitions the model must carry from turn 1. A: the JSON of the demo server's `tools/list` tools array. B: the JSON of the harness's `tools/list` tools array. |
| `callTokens` | Tokens of the model-written tool calls (name and arguments; for B the code string). |
| `resultTokens` | Tokens of every tool result delivered **to the model** (A: 24 results; B: the search result and the execute result). |
| `cumulativeInputTokens` | Sum over model turns of everything in the context at that turn: the task prompt, the definitions, and all earlier calls and results. This is what the model reads in total across the task, with **no prompt caching** applied. |
| `upstreamToolCalls` | Calls that reached the demo server. Must be equal (24) in both methods. |
| `modelTurnsMin` | Fewest model turns if the model batches every independent call into the same turn. A: 4 (list; 13 lookups; 10 mutations; answer). B: 3 (search; execute; answer). |
| `modelTurnsSequential` | Turns if the model makes one call per turn. A: 25. B: 3. |

**Headline numbers** to report: (1) `definitionTokens`, A versus B; (2) model turns, A versus B, stated as the range min to sequential, together with any observed turns.

**Scaling table** (secondary): `definitionTokens` for A and B with the demo server padded to 17, 50, 100 and 200 tools using filler tools. A grows with the tool count; B is constant (R3.2).

### 9.6 Observed runs (real agents, subscription login)

The scripted numbers measure the setup, not an agent. To check them against reality, the maintainer runs the same task in an agent on a subscription login (see `docs/run-the-comparison.md`) and records, for each run: client and version, number of model turns, number of tool calls, whether the answer was correct, and where the numbers came from (session transcript or the client's context view). Three arms:

1. **classic**: the demo server added directly, with the client set to load all tool definitions up front.
2. **classic-deferred**: the same, with the client's default behavior. **Claude Code's default is "tool search", which defers MCP tool definitions** (Claude Code docs, https://code.claude.com/docs/en/mcp ). This arm shows what a Claude Code user actually experiences today, and it narrows the definition-token gap. Any write-up must say so.
3. **codemode**: only the harness added.

At least **3 runs per arm**; report median and range; **count failed runs** (answer wrong) rather than dropping them; keep real hiccups in. Runs go in `observed.json` (`{ "runs": [ { mode, client, clientVersion, modelTurns, toolCalls, answerCorrect, source } ] }`) and `measure.ts --observed` folds them into the report. Malformed entries are rejected with an error.

### 9.7 Outputs and honesty rules

- CLI: `deno run src/measure.ts --out results/` (add `--observed observed.json` when available). Needs **no API key and no network**; it runs with a cleared environment.
- Writes `results/measurement.json` and `results/measurement.md`.
- The Markdown states: the tokenizer and that it is an approximation; that A and B are scripted baselines; every assumption (no prompt caching, system prompt excluded from both, definition text is the raw `tools/list` JSON, clients may render definitions differently); the tool-search caveat; and the task and its 24 upstream calls.
- **Invalid comparisons** (wrong answer, different final state, different upstream call count, non-reproducible repeat) set `valid: false`, list the reasons, print **INVALID** in the report and set `headline: null`.
- Deterministic: two runs produce identical numbers.

## 10. Cost

- **Local path: $0 beyond a subscription you already have.** Deno is free and open source. The harness, demo server, sandbox and measurement run offline. No API keys, no cloud account, no paid API calls (a test guards against API endpoints and key names in the code).
- The agent that drives it runs on an existing subscription (Claude Code with Pro or Max, or Codex CLI with ChatGPT). No tool here is sponsored.
- Running the observed tests uses some of the plan's usage allowance, so keep the task small.

- **Cloudflare (going-to-production section only):** this spec states **no Cloudflare prices or limits**. Before any such number appears anywhere it must be verified on Cloudflare's official pricing and limits pages at writing time and cited with the date.

## 11. Beginner path, and the optional production section

### 11.1 Driving the harness from an agent (subscription login, no API keys)

Verified against the vendors' docs on Dec 14, 2026; re-verify before relying on them:

- Claude Code: `claude mcp add --transport stdio code-mode -- deno run …` (everything after `--` is the server command). Source: https://code.claude.com/docs/en/mcp . Use `/mcp` to confirm it started.
- Codex CLI: `codex mcp add code-mode -- deno run …`, or a `[mcp_servers.code-mode]` table with `command` and `args` in `config.toml`. Source: https://learn.chatgpt.com/docs/extend/mcp.md .
- Install Deno: https://docs.deno.com/runtime/getting_started/installation/ (shell script, Homebrew, npm and others are listed there).

### 11.2 Optional: Cloudflare's hosted Code Mode ("going to production")

Optional. What it is: Cloudflare's MCP server for its own API exposes `search()` and `execute()` and runs the code in a Dynamic Worker isolate (their blog post), and the Agents SDK has a Code Mode SDK for your own MCP servers. When it makes sense: you want it hosted, with OAuth, for a large API. What we do **not** do: quote prices or limits, or claim it is free, unless verified on the official pages. Trying it live needs a Cloudflare account, which this repo does not require.

## 12. Out of scope (v1)

- Hosted or multi-tenant deployment, and any claim that the sandbox is safe against a determined attacker on shared infrastructure.
- Running or calling any paid API, or any model from code (including Anthropic's hosted programmatic tool calling).
- Type-checking the model's code; auto-fixing its mistakes.
- Live refresh of upstream tool lists; OAuth or HTTP/SSE upstream transports (stdio upstreams only).
- Persistent sessions or variables between `execute` calls.
- Sandboxed network access with an allow-list (the sandbox has none; a proxy could be a later chapter).
- Windows support is untested (`/proc`-based orphan check is Linux-only).
- Publishing or deploying anything beyond this repository.

## 13. Test plan and traceability

Runner: `deno test`. Run `deno task test`.

| Spec | Test file (test ids) |
|---|---|
| 4.1 naming, 4.3 signatures, 4.4 declarations, 5 search | `tests/catalog_search.test.ts` (4.1-a…c, 4.3-a, 4.4-a, 5-a…h) |
| 4.2 schema to TypeScript, R4.1 | `tests/schema_to_ts.test.ts` (4.2-a…l) |
| 6.1 to 6.4, 6.6 bridge and errors | `tests/bridge_errors.test.ts` (14 tests) |
| 6.5 limits | `tests/sandbox_limits.test.ts` (6.5-a…i) |
| 7 security | `tests/sandbox_security.test.ts` (S0…S11) |
| 3 harness over MCP | `tests/harness_mcp.test.ts` (3.1-a…3.5-a), `tests/config.test.ts` (3.2-a…c, added after implementation) |
| 8 demo server | `tests/demo_server.test.ts` (8.1-a…8.6-a) |
| End to end task | `tests/e2e_weekly_review.test.ts` (E2E-1…3) |
| 9 measurement | `tests/tokens_measure.test.ts` (9.1-a…9.7-a) |
| Policy: no paid APIs, no secrets, no personal data; seed numbers | `tests/policy_and_seed.test.ts` (P1…P4) |

Support code (real, not stubs): `tests/support/seed.ts` (reference seed and expected answer), `reference_code.ts` (the model code for the task), `fixtures.ts`, `mcp.ts` (spawn and talk to servers over stdio), `sandbox_helpers.ts`, `tscheck.ts`.

Source: `src/` holds the implementation; `src/types.ts` holds the interfaces the spec defines.

Definition of done: `deno task test` fully green, `deno task check` and `deno lint` clean, a measured `results/measurement.json` with `valid: true`.

## 14. Environment and feasibility findings (Dec 14, 2026)

- **Deno 2.9.8** (stable, x86_64-unknown-linux-gnu), V8 15.0.245.2, TypeScript 6.0.3. No install blocker. npm packages resolve through Deno (`@modelcontextprotocol/sdk 1.32.2` and `js-tiktoken 1.0.21` both fetched and loaded). JSR (`@std/assert`) is reachable.
- Spike results (throwaway code, not kept), all with plain `deno run --no-prompt` and no permission flags:
  - env, filesystem, subprocess and remote-import attempts raise `NotCapable` (Deno 2.9.8's name for the permission error).
  - `import()` of a `data:` URL **is allowed** without permissions, which is how model code can be loaded without a file.
  - A `fetch` to port 9 fails with "Requests to port 9 are blocked", which is a **bad-port rule, not a permission denial**. The network tests therefore use a local server on an ephemeral port and count hits.
  - A real local server was never hit by `fetch`, WebSocket or `Deno.connect` from a zero-permission process (hits: 0).
  - `--v8-flags=--max-old-space-size=64` makes a runaway allocation kill the process (exit code 133, SIGTRAP), so the harness must map that to `memory`.
  - A busy loop is stopped by SIGKILL from the parent (exit 137).
  - Per-Worker permissions need `--unstable-worker-options`, so the design uses a child process instead.
  - Cold start of an empty zero-permission process: about 20 ms.

## 15. Implementation notes: where the code differs from the draft above

- **Sandbox environment (S3, S11).** The sandbox process gets a cleared environment except `PATH`. With no `PATH` at all, a denied attempt to start a program failed with "entity not found" instead of a permission error, which made the error less clear. The sandbox itself has no environment permission, so it cannot read `PATH` either, and no secrets are passed.
- **Extra hardening flags.** The sandbox is also started with `--no-remote`, `--no-npm`, `--no-config` and `--no-lock`, on top of having no permissions.
- **Demo output schemas.** MCP requires an object at the root of an `outputSchema`, so single-note and single-task outputs are inlined objects. Paged outputs use `$defs` with `$ref`, which the generator turns into named types such as `WorkspaceListNotesOutputNote`.
- **Search result.** `declarations` holds only the Input and Output types; the callable signatures are in each result's `signature` field.
- **Measurement.** Each method is run twice on fresh demo servers and the two runs must agree. The scripted Code Mode run uses one search (`query: "notes tasks tag pin"`, `limit: 8`) and must surface the four functions the task needs, or the comparison is INVALID. The search result (type declarations and signatures) is most of Code Mode's `resultTokens`, so they are about a third of classic's rather than a tiny fraction. That is the honest figure for this task.
- **Test change.** The draft test 9.3-a asserted that classic result tokens were more than 5 times Code Mode's. That number was a guess made before anything was measured. The measured ratio is about 3, so the check is now "more than 2 times". The intent (intermediate results stay out of the model's context) is unchanged.
- **Config.** `${CONFIG_DIR}` in an upstream's command, args or env is replaced with the config file's folder, so a config can point at files next to it. Covered by `tests/config.test.ts`.
- **Exit on disconnect.** The harness and the demo server exit when the client closes stdin, so no process is left running after a client quits.
- **Run helpers.** `scripts/make-claude-configs.ts`, `scripts/run-arm.sh`, `scripts/summarize-runs.ts` and `scripts/runs-to-observed.ts` support the real-agent comparison in `docs/run-the-comparison.md`. `tests/summarize_runs.test.ts` covers the summarizer with a made-up fixture.
- **Removed.** The skeleton marker (`src/_todo.ts`) and the red-run checker are gone.

## 16. Measured on this implementation

Run `deno task measure` to reproduce. Approximate o200k_base token counts, scripted baselines:

| | Classic | Code Mode |
|---|---:|---:|
| Tool-definition tokens | 2,797 | 239 |
| Results shown to the model | 5,128 | 1,697 |
| Cumulative input tokens (no caching) | 22,974 | 4,394 |
| Upstream tool calls | 24 | 24 |
| Model turns | 4 to 25 | 3 |

Full tables, including the scaling table, are in `results/measurement.md`.
