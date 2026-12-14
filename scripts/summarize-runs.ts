// Reads Claude Code output files written by scripts/run-arm.sh (named <mode>-<run>.jsonl, with an optional
// <mode>-<run>.seconds beside each) and prints CSV rows for the results table (docs/run-the-comparison.md).
// Usage: deno task summarize --client-version 2.1.300 results/runs/*.jsonl
// Reads the stream-json events: counts tool_use blocks, takes the final "result" event for turns, usage, cost.
// Anything it cannot find is left blank: fill it in by hand from the file.

import { expectedReview } from "../src/benchmark.ts";

export interface RunSummary {
  mode: string; run: string; modelTurns?: number; toolCalls: number; answerCorrect: "yes" | "no" | "";
  wallSeconds?: number; inputTokens?: number; cacheCreationTokens?: number; cacheReadTokens?: number;
  outputTokens?: number; costUsd?: number; answerNote: string;
}

const COLUMNS = [
  "mode", "run", "client", "client_version", "model_turns", "tool_calls", "answer_correct", "wall_seconds",
  "input_tokens", "cache_creation_tokens", "cache_read_tokens", "output_tokens", "cost_usd", "source", "notes",
];

type Json = Record<string, unknown>;

/** Parses stream-json lines, or a single --output-format json object, into the events they contain. */
export function parseEvents(text: string): Json[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const whole = JSON.parse(trimmed);
    if (Array.isArray(whole)) return whole as Json[];
    if (whole && typeof whole === "object") return [whole as Json];
  } catch { /* fall through to lines */ }
  const events: Json[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object") events.push(v as Json);
    } catch { /* skip non-JSON lines */ }
  }
  return events;
}

export function checkAnswer(resultText: string): "yes" | "no" | "" {
  if (!resultText) return "";
  const want = expectedReview().map((r) => r.id);
  const found = [...new Set(resultText.match(/n_\d{3}/g) ?? [])];
  const ok = want.every((id) => found.includes(id)) && found.every((id) => want.includes(id));
  return ok ? "yes" : "no";
}

export function summarizeRun(mode: string, run: string, text: string, seconds?: number): RunSummary {
  const events = parseEvents(text);
  let toolCalls = 0;
  for (const e of events) {
    const content = (e.message as Json | undefined)?.content;
    if (e.type === "assistant" && Array.isArray(content)) {
      toolCalls += content.filter((b) => (b as Json)?.type === "tool_use").length;
    }
  }
  const result = events.filter((e) => e.type === "result").pop();
  const usage = (result?.usage ?? {}) as Json;
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const resultText = typeof result?.result === "string" ? result.result : "";
  const durationMs = num(result?.duration_ms);
  return {
    mode, run, modelTurns: num(result?.num_turns), toolCalls, answerCorrect: checkAnswer(resultText),
    wallSeconds: seconds ?? (durationMs !== undefined ? Math.round(durationMs / 1000) : undefined),
    inputTokens: num(usage.input_tokens), cacheCreationTokens: num(usage.cache_creation_input_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens), outputTokens: num(usage.output_tokens),
    costUsd: num(result?.total_cost_usd), answerNote: result ? "" : "no result event found; check the file",
  };
}

export function toCsvRow(s: RunSummary, client: string, clientVersion: string): string {
  const cell = (v: unknown) => {
    const t = v === undefined ? "" : String(v);
    return /[",]/.test(t) ? '"' + t.replaceAll('"', '""') + '"' : t;
  };
  return [
    s.mode, s.run, client, clientVersion, s.modelTurns, s.toolCalls, s.answerCorrect, s.wallSeconds,
    s.inputTokens, s.cacheCreationTokens, s.cacheReadTokens, s.outputTokens, s.costUsd,
    "claude -p stream-json output", s.answerNote,
  ].map(cell).join(",");
}

if (import.meta.main) {
  const args = [...Deno.args];
  let clientVersion = "";
  const vi = args.indexOf("--client-version");
  if (vi >= 0) clientVersion = args.splice(vi, 2)[1] ?? "";
  if (args.length === 0) {
    console.error("usage: deno task summarize --client-version <x.y.z> results/runs/<mode>-<run>.jsonl ...");
    Deno.exit(2);
  }
  console.log(COLUMNS.join(","));
  for (const file of args.sort()) {
    const base = file.split("/").pop()!.replace(/\.jsonl?$/, "");
    const m = base.match(/^(.*)-(\d+)$/);
    if (!m) throw new Error("file name must look like <mode>-<run>.jsonl: " + file);
    let seconds: number | undefined;
    try {
      seconds = Number((await Deno.readTextFile(file.replace(/\.jsonl?$/, ".seconds"))).trim());
      if (!Number.isFinite(seconds)) seconds = undefined;
    } catch { /* no timing file */ }
    console.log(toCsvRow(summarizeRun(m[1], m[2], await Deno.readTextFile(file), seconds), "claude-code", clientVersion));
  }
}
