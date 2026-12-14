import { buildCatalog } from "./catalog.ts";
import { expectedReview, type ReviewRow, TASK_PROMPT, WEEKLY_REVIEW_CODE } from "./benchmark.ts";
import { seedNotes } from "./demo_server/seed.ts";
import { listToolDefinitions } from "./demo_server/server.ts";
import { handleExecute, handleSearch, harnessToolDefinitions } from "./harness.ts";
import { countTokens, TOKENIZER_NAME } from "./tokens.ts";
import { connectUpstreams, type Upstreams } from "./upstream.ts";

// Spec section 9: the measurement script. Offline, deterministic, no API keys.

export interface MethodMetrics {
  definitionTokens: number;
  callTokens: number;
  resultTokens: number;
  cumulativeInputTokens: number;
  upstreamToolCalls: number;
  modelTurnsMin: number;
  modelTurnsSequential: number;
  answerMatchesExpected: boolean;
  finalStateMatchesExpected: boolean;
}
export interface ObservedRun {
  mode: "classic" | "classic-deferred" | "codemode";
  client: string;
  clientVersion: string;
  modelTurns: number;
  toolCalls: number;
  answerCorrect: boolean;
  source: string; // where the numbers came from, e.g. "claude code session transcript"
}
export interface ObservedSummary {
  mode: "classic" | "classic-deferred" | "codemode";
  runs: number;
  correctRuns: number;
  modelTurnsMedian: number;
  modelTurnsMin: number;
  modelTurnsMax: number;
}
export interface MeasureOptions {
  outDir?: string;
  observedPath?: string;
  scalingSizes?: number[];
  /** Test hook: replace the code-mode task code, to prove a wrong answer invalidates the comparison. */
  codeModeCodeOverride?: string;
}
export interface MeasurementReport {
  valid: boolean;
  invalidReasons: string[];
  tokenizer: string;
  generatedAt: string;
  classic: MethodMetrics;
  codeMode: MethodMetrics;
  scaling: { tools: number; classicDefinitionTokens: number; codeModeDefinitionTokens: number }[];
  headline: null | {
    definitionTokens: { classic: number; codeMode: number };
    modelTurns: { classicMin: number; classicSequential: number; codeMode: number };
  };
  observed?: ObservedSummary[];
  assumptions: string[];
}

const DEMO_MAIN = decodeURIComponent(new URL("./demo_server/main.ts", import.meta.url).pathname);
const DEMO_TOOL_COUNT = 17;
const MODES = ["classic", "classic-deferred", "codemode"] as const;

export const ASSUMPTIONS = [
  "Token counts use the o200k_base tokenizer from js-tiktoken. This is an approximation, not the Claude tokenizer, so absolute numbers differ from what a vendor reports; ratios and trends are the claim.",
  "Both methods are scripted baselines, not a model. Classic: one list call, then 13 lookups in parallel, then 10 changes in parallel, then the answer. Code Mode: one search call, one execute call, then the answer. A real model may take more or fewer steps.",
  "Definition tokens are the raw JSON of the tools/list array. Clients may render definitions differently, and some defer them (for example Claude Code's tool search), which lowers the classic cost in practice.",
  "Cumulative input tokens add up the whole context at each model turn, using the batched (fewest-turns) schedule, which is the most favorable schedule for classic. Prompt caching is not modeled, and the system prompt is excluded from both methods.",
  "Tool results are counted as the text content a server returns. Structured content, which duplicates it, is not counted.",
  "Same task, same seed data and a fresh demo server for every run. Both methods must give the same answer and leave the same final state, or the comparison is marked INVALID.",
];

// ---------- helpers ----------

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

async function startDemo(): Promise<Upstreams> {
  return await connectUpstreams([{ name: "workspace", command: "deno", args: ["run", "--no-prompt", "--allow-env", "--allow-read", DEMO_MAIN] }]);
}

/** Context size at each model turn, given the tokens already in context and what each batch adds. */
function cumulative(base: number, batches: { call: number; result: number }[][]): number {
  let context = base;
  let total = 0;
  for (const batch of batches) {
    total += context; // the model reads the whole context at this turn
    for (const c of batch) context += c.call + c.result;
  }
  return total + context; // the final-answer turn
}

async function finalState(up: Upstreams, expected: ReviewRow[]): Promise<boolean> {
  const ids = expected.map((r) => r.id);
  const reviewed = await up.rawCall("workspace", "list_notes", { tag: "review", limit: 100 });
  const pinned = await up.rawCall("workspace", "list_notes", { pinned: true, limit: 100 });
  const reviewIds = (JSON.parse(reviewed.text).notes as { id: string }[]).map((n) => n.id);
  const pinnedIds = (JSON.parse(pinned.text).notes as { id: string }[]).map((n) => n.id).sort();
  const wantPinned = [...new Set([...seedNotes().filter((n) => n.pinned).map((n) => n.id), ...ids])].sort();
  return canonical(reviewIds.sort()) === canonical([...ids].sort()) && canonical(pinnedIds) === canonical(wantPinned);
}

// ---------- the two methods ----------

async function runClassic(expected: ReviewRow[]): Promise<MethodMetrics> {
  const up = await startDemo();
  try {
    const definitionTokens = countTokens(JSON.stringify(up.rawTools));
    const batches: { call: number; result: number }[][] = [];
    let upstreamCalls = 0;
    let callTokens = 0, resultTokens = 0;
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await up.rawCall("workspace", name, args);
      const entry = { call: countTokens(JSON.stringify({ name, arguments: args })), result: countTokens(r.text) };
      upstreamCalls++;
      callTokens += entry.call;
      resultTokens += entry.result;
      return { entry, json: JSON.parse(r.text) };
    };
    // Turn 1: list the urgent notes.
    const list = await call("list_notes", { tag: "urgent", limit: 100 });
    batches.push([list.entry]);
    const urgent = list.json.notes as { id: string; title: string }[];
    // Turn 2: one task lookup per note, all in the same turn.
    const lookups = await Promise.all(urgent.map((n) => call("list_tasks", { noteId: n.id, status: "open" })));
    batches.push(lookups.map((l) => l.entry));
    const rows: ReviewRow[] = urgent.map((n, i) => ({
      id: n.id, title: n.title,
      openHighTasks: (lookups[i].json.tasks as { priority: string }[]).filter((t) => t.priority === "high").length,
    })).filter((r) => r.openHighTasks > 0).sort((a, b) => a.id.localeCompare(b.id));
    // Turn 3: pin and tag every match, all in the same turn.
    const changes = await Promise.all(rows.flatMap((r) => [
      call("pin_note", { id: r.id, pinned: true }),
      call("add_tag", { id: r.id, tag: "review" }),
    ]));
    batches.push(changes.map((c) => c.entry));
    return {
      definitionTokens, callTokens, resultTokens,
      cumulativeInputTokens: cumulative(countTokens(TASK_PROMPT) + definitionTokens, batches),
      upstreamToolCalls: upstreamCalls,
      modelTurnsMin: batches.length + 1,
      modelTurnsSequential: upstreamCalls + 1,
      answerMatchesExpected: canonical(rows) === canonical(expected),
      finalStateMatchesExpected: await finalState(up, expected),
    };
  } finally {
    await up.close();
  }
}

async function runCodeMode(expected: ReviewRow[], code: string): Promise<{ metrics: MethodMetrics; surfaced: boolean }> {
  const up = await startDemo();
  try {
    const catalog = buildCatalog(up.tools);
    const deps = { catalog, callTool: up.callTool };
    const definitionTokens = countTokens(JSON.stringify(harnessToolDefinitions()));

    const searchArgs = { query: "notes tasks tag pin", limit: 8 };
    const search = handleSearch(deps, searchArgs);
    const searchText = search.content[0].text;
    const surfaced = ["workspace.listNotes", "workspace.listTasks", "workspace.pinNote", "workspace.addTag"]
      .every((q) => (JSON.parse(searchText).results as { qualifiedName: string }[]).some((r) => r.qualifiedName === q));

    const execArgs = { code };
    const exec = await handleExecute(deps, execArgs);
    const execText = exec.content[0].text;
    const parsed = JSON.parse(execText) as { ok: boolean; result?: unknown; toolCalls: number };

    const s = { call: countTokens(JSON.stringify({ name: "search", arguments: searchArgs })), result: countTokens(searchText) };
    const e = { call: countTokens(JSON.stringify({ name: "execute", arguments: execArgs })), result: countTokens(execText) };
    return {
      surfaced,
      metrics: {
        definitionTokens, callTokens: s.call + e.call, resultTokens: s.result + e.result,
        cumulativeInputTokens: cumulative(countTokens(TASK_PROMPT) + definitionTokens, [[s], [e]]),
        upstreamToolCalls: parsed.toolCalls,
        modelTurnsMin: 3,
        modelTurnsSequential: 3,
        answerMatchesExpected: parsed.ok && canonical(parsed.result) === canonical(expected),
        finalStateMatchesExpected: await finalState(up, expected),
      },
    };
  } finally {
    await up.close();
  }
}

// ---------- observed runs ----------

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function parseObserved(text: string): ObservedSummary[] {
  let raw: { runs?: unknown };
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error("observed file is not valid JSON: " + (e as Error).message);
  }
  if (!Array.isArray(raw.runs) || raw.runs.length === 0) throw new Error("observed file needs a non-empty \"runs\" array");
  const runs = raw.runs.map((r: Record<string, unknown>, i: number): ObservedRun => {
    const bad = (why: string) => new Error("observed run " + (i + 1) + ": " + why);
    if (!MODES.includes(r.mode as never)) throw bad("mode must be one of " + MODES.join(", "));
    for (const key of ["client", "clientVersion", "source"]) if (typeof r[key] !== "string" || !r[key]) throw bad(key + " must be a non-empty string");
    for (const key of ["modelTurns", "toolCalls"]) if (typeof r[key] !== "number" || !Number.isFinite(r[key] as number) || (r[key] as number) < 0) throw bad(key + " must be a number");
    if (typeof r.answerCorrect !== "boolean") throw bad("answerCorrect must be true or false");
    return r as unknown as ObservedRun;
  });
  return MODES.filter((m) => runs.some((r) => r.mode === m)).map((mode) => {
    const mine = runs.filter((r) => r.mode === mode);
    const turns = mine.map((r) => r.modelTurns);
    return {
      mode, runs: mine.length, correctRuns: mine.filter((r) => r.answerCorrect).length,
      modelTurnsMedian: median(turns), modelTurnsMin: Math.min(...turns), modelTurnsMax: Math.max(...turns),
    };
  });
}

// ---------- the measurement ----------

/** Spec section 9. */
export async function runMeasurement(options: MeasureOptions = {}): Promise<MeasurementReport> {
  const expected = expectedReview();
  const code = options.codeModeCodeOverride ?? WEEKLY_REVIEW_CODE;
  const observed = options.observedPath ? parseObserved(await Deno.readTextFile(options.observedPath)) : undefined;

  // Run each method twice (fresh servers) to prove the numbers are reproducible.
  const [c1, c2, m1, m2] = await Promise.all([
    runClassic(expected), runClassic(expected), runCodeMode(expected, code), runCodeMode(expected, code),
  ]);
  const classic = c1, codeMode = m1.metrics;
  const reasons: string[] = [];
  if (canonical(c1) !== canonical(c2) || canonical(m1.metrics) !== canonical(m2.metrics)) reasons.push("repeat runs gave different numbers (not reproducible)");
  if (!classic.answerMatchesExpected) reasons.push("classic answer does not match the expected answer");
  if (!codeMode.answerMatchesExpected) reasons.push("code mode answer does not match the expected answer");
  if (!classic.finalStateMatchesExpected) reasons.push("classic final store state does not match the expected state");
  if (!codeMode.finalStateMatchesExpected) reasons.push("code mode final store state does not match the expected state");
  if (classic.upstreamToolCalls !== codeMode.upstreamToolCalls) reasons.push("the two methods made a different number of upstream tool calls");
  if (!m1.surfaced) reasons.push("the scripted search did not surface the functions the task needs");

  const sizes = options.scalingSizes ?? [17, 50, 100, 200];
  const scaling = sizes.map((tools) => ({
    tools,
    classicDefinitionTokens: countTokens(JSON.stringify(listToolDefinitions(Math.max(0, tools - DEMO_TOOL_COUNT)))),
    codeModeDefinitionTokens: countTokens(JSON.stringify(harnessToolDefinitions())),
  }));
  const at17 = scaling.find((s) => s.tools === DEMO_TOOL_COUNT);
  if (at17 && at17.classicDefinitionTokens !== classic.definitionTokens) reasons.push("scaling table at 17 tools disagrees with the measured classic definitions");

  const valid = reasons.length === 0;
  return {
    valid, invalidReasons: reasons, tokenizer: TOKENIZER_NAME, generatedAt: new Date().toISOString(),
    classic, codeMode, scaling,
    headline: valid
      ? {
        definitionTokens: { classic: classic.definitionTokens, codeMode: codeMode.definitionTokens },
        modelTurns: { classicMin: classic.modelTurnsMin, classicSequential: classic.modelTurnsSequential, codeMode: codeMode.modelTurnsMin },
      }
      : null,
    ...(observed ? { observed } : {}),
    assumptions: ASSUMPTIONS,
  };
}

/** Spec section 9.6: Markdown report. Pure function of the report. */
export function renderMarkdown(report: MeasurementReport): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const { classic: a, codeMode: b } = report;
  const lines: string[] = [];
  lines.push(report.valid ? "# Code Mode measurement" : "# Code Mode measurement: INVALID");
  lines.push("");
  if (!report.valid) {
    lines.push("**INVALID comparison. No headline numbers are given.** Reasons:");
    for (const r of report.invalidReasons) lines.push("- " + r);
    lines.push("");
  }
  lines.push("Task: " + TASK_PROMPT);
  lines.push("");
  lines.push("Expected answer: 5 notes (n_006, n_012, n_015, n_027, n_036). Both methods do the same task on the same data and make " + a.upstreamToolCalls + " upstream tool calls (1 list, 13 task lookups, 5 pins, 5 tags = 24 expected).");
  lines.push("");
  lines.push("Tokenizer: " + report.tokenizer + ". Counts are an approximation. Both methods below are scripted baselines, not a live model.");
  lines.push("");
  if (report.headline) {
    lines.push("## Headline");
    lines.push("");
    lines.push("- Tool-definition tokens the model carries from turn 1: **" + n(a.definitionTokens) + "** (classic, all 17 tools) versus **" + n(b.definitionTokens) + "** (search and execute).");
    lines.push("- Model turns for the same task: classic **" + a.modelTurnsMin + "** (everything batched) to **" + a.modelTurnsSequential + "** (one call at a time), Code Mode **" + b.modelTurnsMin + "**.");
    lines.push("");
  }
  lines.push("## Scripted baseline");
  lines.push("");
  lines.push("| Metric | Classic (direct tool calls) | Code Mode (search and execute) |");
  lines.push("|---|---:|---:|");
  const row = (label: string, x: number, y: number) => lines.push("| " + label + " | " + n(x) + " | " + n(y) + " |");
  row("Tool-definition tokens", a.definitionTokens, b.definitionTokens);
  row("Tokens of the model's tool calls", a.callTokens, b.callTokens);
  row("Tokens of results shown to the model", a.resultTokens, b.resultTokens);
  row("Cumulative input tokens across turns (no prompt caching)", a.cumulativeInputTokens, b.cumulativeInputTokens);
  row("Upstream tool calls", a.upstreamToolCalls, b.upstreamToolCalls);
  row("Model turns (fewest)", a.modelTurnsMin, b.modelTurnsMin);
  row("Model turns (one call per turn)", a.modelTurnsSequential, b.modelTurnsSequential);
  lines.push("| Answer correct | " + (a.answerMatchesExpected ? "yes" : "NO") + " | " + (b.answerMatchesExpected ? "yes" : "NO") + " |");
  lines.push("| Final store state correct | " + (a.finalStateMatchesExpected ? "yes" : "NO") + " | " + (b.finalStateMatchesExpected ? "yes" : "NO") + " |");
  lines.push("");
  lines.push("## Tool-definition tokens as the number of tools grows");
  lines.push("");
  lines.push("| Tools | Classic | Code Mode |");
  lines.push("|---:|---:|---:|");
  for (const s of report.scaling) lines.push("| " + s.tools + " | " + n(s.classicDefinitionTokens) + " | " + n(s.codeModeDefinitionTokens) + " |");
  lines.push("");
  lines.push("Tools beyond the first 17 are do-nothing filler tools with realistic descriptions, used only for this table.");
  lines.push("");
  if (report.observed?.length) {
    lines.push("## Observed runs (real agent, recorded by hand)");
    lines.push("");
    lines.push("| Arm | Runs | Correct answers | Model turns (median) | Range |");
    lines.push("|---|---:|---:|---:|---|");
    for (const o of report.observed) lines.push("| " + o.mode + " | " + o.runs + " | " + o.correctRuns + " of " + o.runs + " | " + o.modelTurnsMedian + " | " + o.modelTurnsMin + " to " + o.modelTurnsMax + " |");
    lines.push("");
    lines.push("These observed numbers come from real agent sessions, not from the scripted baseline. Wrong answers are counted, not dropped, and real models vary from run to run.");
    lines.push("");
  }
  lines.push("## Assumptions and caveats");
  lines.push("");
  for (const x of report.assumptions) lines.push("- " + x);
  lines.push("");
  lines.push("Generated " + report.generatedAt + ".");
  lines.push("");
  return lines.join("\n");
}

// ---------- command line ----------

if (import.meta.main) {
  const arg = (name: string) => {
    const i = Deno.args.indexOf(name);
    return i >= 0 ? Deno.args[i + 1] : undefined;
  };
  const outDir = arg("--out") ?? "results";
  try {
    const report = await runMeasurement({ observedPath: arg("--observed") });
    await Deno.mkdir(outDir, { recursive: true });
    await Deno.writeTextFile(outDir + "/measurement.json", JSON.stringify(report, null, 2) + "\n");
    await Deno.writeTextFile(outDir + "/measurement.md", renderMarkdown(report));
    console.log(renderMarkdown(report));
    if (!report.valid) Deno.exit(1);
  } catch (e) {
    console.error("measure: " + (e instanceof Error ? e.message : String(e)));
    Deno.exit(1);
  }
  Deno.exit(0);
}
