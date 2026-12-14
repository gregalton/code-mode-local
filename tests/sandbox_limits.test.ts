// Spec section 6.5: timeouts, memory, output caps, tool-call caps, concurrency.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { assertFail, assertOk, fakeUpstream, run } from "./support/sandbox_helpers.ts";

Deno.test("6.5-a a busy loop is killed at the timeout, with a readable error", async () => {
  const t0 = performance.now();
  const r = assertFail(await run("async () => { while (true) {} }", { limits: { timeoutMs: 500 } }), "timeout");
  assert(performance.now() - t0 < 3000, "must return shortly after the timeout");
  assertStringIncludes(r.error.message, "500");
  assert(r.error.hint, "hint tells the model what to do");
});

Deno.test("6.5-b a promise that never resolves also times out", async () => {
  assertFail(await run("async () => await new Promise(() => {})", { limits: { timeoutMs: 400 } }), "timeout");
});

Deno.test("6.5-c waiting on a slow tool counts toward the timeout", async () => {
  const slow = fakeUpstream(() => "late", 5000);
  assertFail(await run("async () => await notes.getNote({ id: 'n_001' })", { limits: { timeoutMs: 400 }, callTool: slow.callTool }), "timeout");
});

Deno.test("6.5-d a memory hog is stopped (kind memory) and the next run still works", async () => {
  const r = await run(`async () => { const keep: number[][] = []; while (true) keep.push(new Array(1_000_000).fill(1)); }`, { limits: { maxHeapMb: 32, timeoutMs: 8000 } });
  assertFail(r, "memory");
  assertEquals(assertOk(await run("async () => 'still fine'")).result, "still fine");
});

Deno.test("6.5-e an oversized result is refused with the size, the cap, and advice to filter in code", async () => {
  const r = assertFail(await run("async () => 'x'.repeat(100000)", { limits: { maxResultBytes: 1000 } }), "output_limit");
  assertStringIncludes(r.error.message, "1000");
  assertStringIncludes(r.error.message, "100");
  assert(r.error.hint && /filter|summar|slice|aggregate/i.test(r.error.hint));
  assert((r.preview ?? "").length <= 200, "at most a short preview, never the whole payload");
});

Deno.test("6.5-f logs are captured and capped; a capped log does not fail the run", async () => {
  const r = assertOk(await run(`async () => { for (let i = 0; i < 10000; i++) console.log("line " + i); return "done"; }`, { limits: { maxLogBytes: 500 } }));
  assertEquals(r.result, "done");
  assertEquals(r.logsTruncated, true);
  assert(new TextEncoder().encode(r.logs.join("\n")).length <= 600);
  const small = assertOk(await run(`async () => { console.log("a"); console.warn("b"); console.error("c"); return 1; }`));
  assertEquals(small.logs.length, 3);
  assertEquals(small.logsTruncated, false);
});

Deno.test("6.5-g the tool-call cap stops a runaway loop; no more than the cap reaches the upstream", async () => {
  const up = fakeUpstream(() => ({ ok: true }));
  const r = assertFail(
    await run("async () => { for (let i = 0; i < 50; i++) await notes.getNote({ id: 'n_001' }); }", { limits: { maxToolCalls: 10 }, callTool: up.callTool }),
    "tool_call_limit",
  );
  assertStringIncludes(r.error.message, "10");
  assert(up.rec.calls.length <= 10);
});

Deno.test("6.5-h parallel calls work and in-flight calls never exceed maxConcurrentToolCalls", async () => {
  const up = fakeUpstream((_t, a) => ({ echoed: a.id as string }), 30);
  const r = assertOk(await run(
    "async () => (await Promise.all(Array.from({ length: 20 }, (_, i) => notes.getNote({ id: 'n_' + i })))).map((x: any) => x.echoed)",
    { limits: { maxConcurrentToolCalls: 4 }, callTool: up.callTool },
  ));
  assertEquals((r.result as string[]).length, 20);
  assertEquals((r.result as string[])[7], "n_7", "results keep their order");
  assert(up.rec.maxInFlight <= 4 && up.rec.maxInFlight > 1, "in flight: " + up.rec.maxInFlight);
  assertEquals(r.toolCalls, 20);
});

Deno.test("6.5-i defaults apply when no limits are given (a quick job needs no configuration)", async () => {
  const r = assertOk(await run("async () => 'x'.repeat(5000)"));
  assertEquals((r.result as string).length, 5000);
});
