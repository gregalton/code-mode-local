// The helper that turns Claude Code output files into results-table rows. Uses a made-up fixture, not a real run.
import { assertEquals } from "@std/assert";
import { checkAnswer, summarizeRun, toCsvRow } from "../scripts/summarize-runs.ts";

const answer = [
  ["n_006", "Note 006: Reading"], ["n_012", "Note 012: Travel"], ["n_015", "Note 015: Garden"],
  ["n_027", "Note 027: Recipe"], ["n_036", "Note 036: Travel"],
].map(([id, title]) => id + " " + title + " 1").join("\n");

const lines = [
  { type: "system", subtype: "init" },
  { type: "assistant", message: { content: [{ type: "text", text: "on it" }, { type: "tool_use", name: "mcp__x__a" }] } },
  { type: "user", message: { content: [{ type: "tool_result" }] } },
  { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__x__b" }, { type: "tool_use", name: "mcp__x__c" }] } },
  { type: "result", num_turns: 3, total_cost_usd: 0.5, duration_ms: 42000, result: answer,
    usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 40 } },
].map((e) => JSON.stringify(e)).join("\n");

Deno.test("summarize: stream-json lines give turns, tool calls, usage, cost, and a correct answer", () => {
  const s = summarizeRun("classic", "1", lines);
  assertEquals([s.modelTurns, s.toolCalls, s.answerCorrect, s.wallSeconds, s.costUsd], [3, 3, "yes", 42, 0.5]);
  assertEquals([s.inputTokens, s.cacheCreationTokens, s.cacheReadTokens, s.outputTokens], [10, 20, 30, 40]);
});

Deno.test("summarize: a single json result object works, and a timing file value wins", () => {
  const one = JSON.stringify({ type: "result", num_turns: 5, result: answer });
  const s = summarizeRun("codemode", "2", one, 99);
  assertEquals([s.modelTurns, s.toolCalls, s.wallSeconds], [5, 0, 99]);
});

Deno.test("summarize: wrong or extra notes are marked no; missing result is left blank", () => {
  assertEquals(checkAnswer(answer + "\nn_001 Extra"), "no");
  assertEquals(checkAnswer("n_006 only"), "no");
  assertEquals(checkAnswer(""), "");
  assertEquals(summarizeRun("classic", "3", "not json at all").answerNote.includes("no result"), true);
});

Deno.test("summarize: csv row has 15 columns and quotes commas", () => {
  const row = toCsvRow(summarizeRun("classic", "1", lines), "claude-code", "9.9.9");
  assertEquals(row.split(",").length, 15);
  assertEquals(toCsvRow({ mode: "m", run: "1", toolCalls: 0, answerCorrect: "", answerNote: "a, b" }, "c", "v").endsWith('"a, b"'), true);
});
