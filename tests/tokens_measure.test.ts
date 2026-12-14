// Spec section 9: token counting and the measurement script.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { countTokens, TOKENIZER_NAME } from "../src/tokens.ts";
import { renderMarkdown, runMeasurement } from "../src/measure.ts";
import { WRONG_WEEKLY_REVIEW_CODE } from "./support/reference_code.ts";
import { ROOT } from "./support/mcp.ts";

Deno.test("9.1-a token counter: empty is 0, known string has the known count, deterministic, names its tokenizer", () => {
  assertEquals(countTokens(""), 0);
  assertEquals(countTokens("Hello world, create_note"), 5); // o200k_base, checked with js-tiktoken 1.0.21
  assertEquals(countTokens("same input"), countTokens("same input"));
  assert(countTokens("a longer piece of text than before") > countTokens("short"));
  assertStringIncludes(TOKENIZER_NAME, "o200k_base");
  assertStringIncludes(TOKENIZER_NAME, "approximation");
});

Deno.test("9.2-a scripted run: both methods finish the same task correctly with the same upstream work", async () => {
  const r = await runMeasurement();
  assertEquals(r.valid, true, r.invalidReasons.join("; "));
  for (const m of [r.classic, r.codeMode]) {
    assertEquals(m.answerMatchesExpected, true);
    assertEquals(m.finalStateMatchesExpected, true);
    assertEquals(m.upstreamToolCalls, 24, "1 list + 13 task lists + 10 mutations");
  }
});

Deno.test("9.3-a headline numbers: definitions shrink, turns shrink, and the turn definitions are the specified ones", async () => {
  const r = await runMeasurement();
  assert(r.headline);
  assert(r.classic.definitionTokens > r.codeMode.definitionTokens);
  assert(r.codeMode.definitionTokens <= 500);
  assertEquals(r.classic.modelTurnsMin, 4, "list, then 13 lookups in parallel, then 10 mutations in parallel, then the answer");
  assertEquals(r.classic.modelTurnsSequential, 25, "24 calls one at a time, then the answer");
  assertEquals(r.codeMode.modelTurnsMin, 3, "search, execute, answer");
  assertEquals(r.headline.definitionTokens, { classic: r.classic.definitionTokens, codeMode: r.codeMode.definitionTokens });
  // The first draft guessed 5x before anything was measured. Measured: about 3x, because Code Mode's results include the search answer
  // (signatures and types). The point of the check is unchanged: intermediate results stay out of the model's context.
  assert(r.classic.resultTokens > 2 * r.codeMode.resultTokens, "intermediate results stay out of the model's context in code mode");
  assert(r.classic.cumulativeInputTokens > r.codeMode.cumulativeInputTokens);
});

Deno.test("9.4-a scaling table: classic definitions grow with the tool count, code mode stays flat", async () => {
  const r = await runMeasurement({ scalingSizes: [17, 50, 100, 200] });
  assertEquals(r.scaling.map((s) => s.tools), [17, 50, 100, 200]);
  for (let i = 1; i < r.scaling.length; i++) assert(r.scaling[i].classicDefinitionTokens > r.scaling[i - 1].classicDefinitionTokens);
  assertEquals(new Set(r.scaling.map((s) => s.codeModeDefinitionTokens)).size, 1);
});

Deno.test("9.5-a reproducible: two runs give identical numbers (timestamp aside)", async () => {
  const strip = (x: Awaited<ReturnType<typeof runMeasurement>>) => ({ ...x, generatedAt: "" });
  assertEquals(strip(await runMeasurement()), strip(await runMeasurement()));
});

Deno.test("9.5-b honesty gate: a wrong answer in code mode invalidates the comparison and removes the headline", async () => {
  const r = await runMeasurement({ codeModeCodeOverride: WRONG_WEEKLY_REVIEW_CODE });
  assertEquals(r.valid, false);
  assertEquals(r.headline, null);
  assertEquals(r.codeMode.answerMatchesExpected, false);
  assert(r.invalidReasons.some((x) => /answer/i.test(x)));
  const md = renderMarkdown(r);
  assertStringIncludes(md, "INVALID");
});

Deno.test("9.6-a the Markdown report states its method: tokenizer, scripted baseline, assumptions, caveats", async () => {
  const md = renderMarkdown(await runMeasurement());
  for (const phrase of ["o200k_base", "scripted", "approximation", "prompt caching", "tool search", "same task", "24"]) {
    assertStringIncludes(md.toLowerCase(), phrase.toLowerCase());
  }
  assert(!/TBD|TODO|lorem|\[\[/.test(md), "no placeholders in a real report");
});

Deno.test("9.6-b observed runs from a real client are summarized with median and range, and wrong answers are counted, not hidden", async () => {
  const path = await Deno.makeTempFile({ suffix: ".json" });
  const run = (mode: string, turns: number, ok = true) => ({ mode, client: "claude-code", clientVersion: "x", modelTurns: turns, toolCalls: 24, answerCorrect: ok, source: "session transcript" });
  await Deno.writeTextFile(path, JSON.stringify({ runs: [run("classic", 9), run("classic", 12), run("classic", 10, false), run("codemode", 3), run("codemode", 4), run("codemode", 3)] }));
  const r = await runMeasurement({ observedPath: path });
  const classic = r.observed!.find((o) => o.mode === "classic")!;
  assertEquals([classic.runs, classic.correctRuns, classic.modelTurnsMedian, classic.modelTurnsMin, classic.modelTurnsMax], [3, 2, 10, 9, 12]);
  const cm = r.observed!.find((o) => o.mode === "codemode")!;
  assertEquals([cm.runs, cm.modelTurnsMedian], [3, 3]);
  assertStringIncludes(renderMarkdown(r), "observed");
});

Deno.test("9.6-c malformed observed data is rejected with a readable error, not silently ignored", async () => {
  const path = await Deno.makeTempFile({ suffix: ".json" });
  await Deno.writeTextFile(path, JSON.stringify({ runs: [{ mode: "classic" }] }));
  await assertRejects(() => runMeasurement({ observedPath: path }), Error, "observed");
});

Deno.test("9.7-a CLI: writes measurement.json and measurement.md, needs no API keys, exits 0", async () => {
  const out = await Deno.makeTempDir({ prefix: "measure-out-" });
  const p = await new Deno.Command("deno", {
    args: ["run", "--no-prompt", "--allow-env", "--allow-read", "--allow-write=" + out, "--allow-run=deno", ROOT + "src/measure.ts", "--out", out],
    clearEnv: true,
    env: { PATH: Deno.env.get("PATH") ?? "", HOME: Deno.env.get("HOME") ?? "" },
    stdout: "piped", stderr: "piped",
  }).output();
  assertEquals(p.code, 0, new TextDecoder().decode(p.stderr));
  const json = JSON.parse(await Deno.readTextFile(out + "/measurement.json"));
  assertEquals(json.valid, true);
  assertStringIncludes(await Deno.readTextFile(out + "/measurement.md"), "o200k_base");
});
