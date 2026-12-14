// Spec sections 6.1 to 6.4 and 6.6: code forms, tool-call bridging, result shapes, error propagation.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { assertFail, assertOk, fakeUpstream, run } from "./support/sandbox_helpers.ts";

Deno.test("6.1-a code forms: async arrow function, async function expression, and a bare function body all run", async () => {
  assertEquals(assertOk(await run("async () => 1 + 1")).result, 2);
  assertEquals(assertOk(await run("async function () { return 'f'; }")).result, "f");
  assertEquals(assertOk(await run("const x = await Promise.resolve(40); return x + 2;")).result, 42);
});

Deno.test("6.1-b TypeScript syntax is accepted and erased (types are not checked)", async () => {
  const r = assertOk(await run("async () => { const n: number = 41; const o: { a: number } = { a: 1 }; return (n as number) + o.a; }"));
  assertEquals(r.result, 42);
});

Deno.test("6.6-a a tool call goes over the bridge with server, original tool name and args; the value comes back", async () => {
  const up = fakeUpstream((tool, args) => ({ tool, got: args, nested: { list: [1, null, "ü"] } }));
  const r = assertOk(await run("async () => await notes.createNote({ title: 'T', body: 'B', tags: ['a'] })", { callTool: up.callTool }));
  assertEquals(up.rec.calls, [{ server: "notes", tool: "create_note", args: { title: "T", body: "B", tags: ["a"] } }]);
  assertEquals(r.result, { tool: "create_note", got: { title: "T", body: "B", tags: ["a"] }, nested: { list: [1, null, "ü"] } });
  assertEquals(r.toolCalls, 1);
  assert(r.toolResultBytes > 0);
});

Deno.test("6.6-b code can loop, filter and aggregate in the sandbox; only the return value is reported", async () => {
  const up = fakeUpstream((_t, a) => ({ id: a.id as string, big: "z".repeat(2000) }));
  const r = assertOk(await run(
    "async () => { let n = 0; for (const id of ['a','b','c']) { const x: any = await notes.getNote({ id }); n += x.big.length; } return n; }",
    { callTool: up.callTool },
  ));
  assertEquals(r.result, 6000);
  assert(r.toolResultBytes >= 6000, "bytes that stayed inside the sandbox are counted");
});

Deno.test("6.4-a upstream tool errors throw ToolError inside the code and can be caught", async () => {
  const up = fakeUpstream((_t, a) => { throw new Error("Note " + a.id + " not found"); });
  const r = assertOk(await run(
    "async () => { try { await notes.getNote({ id: 'n_999' }); return 'no error'; } catch (e) { return { name: (e as Error).name, message: (e as Error).message }; } }",
    { callTool: up.callTool },
  ));
  assertEquals(r.result, { name: "ToolError", message: "Note n_999 not found" });
});

Deno.test("6.4-b an uncaught tool error ends the run as tool_error and names the tool and the upstream message", async () => {
  const up = fakeUpstream(() => { throw new Error("Note n_999 not found"); });
  const r = assertFail(await run("async () => await notes.getNote({ id: 'n_999' })", { callTool: up.callTool }), "tool_error");
  assertEquals(r.error.tool, "notes.getNote");
  assertStringIncludes(r.error.message, "Note n_999 not found");
  assertEquals(r.toolCalls, 1);
});

Deno.test("6.4-c missing required fields are caught before the upstream is called", async () => {
  const up = fakeUpstream();
  const r = assertFail(await run("async () => await notes.createNote({ body: 'only a body' })", { callTool: up.callTool }), "tool_error");
  assertStringIncludes(r.error.message, "title");
  assertStringIncludes(r.error.message, "notes.createNote");
  assertEquals(up.rec.calls.length, 0);
});

Deno.test("6.4-d syntax errors report a line and column relative to the model's own code", async () => {
  const r = assertFail(await run("async () => {\n  const a = 1;\n  const = 2;\n  return a;\n}"), "syntax");
  assertEquals(r.error.line, 3);
  assert(typeof r.error.column === "number");
  assertEquals(r.toolCalls, 0);
});

Deno.test("6.4-e runtime errors keep name, message and a trimmed stack with the model's own line numbers", async () => {
  const r = assertFail(await run("async () => {\n  const o: any = undefined;\n  return o.missing.deeper;\n}"), "runtime");
  assertEquals(r.error.name, "TypeError");
  assert(r.error.message.length > 0);
  assertEquals(r.error.line, 3);
  assert((r.error.stack ?? "").split("\n").length <= 5, "stack is trimmed");
});

Deno.test("6.4-f a thrown non-Error value is still reported readably", async () => {
  const r = assertFail(await run("async () => { throw 'plain string'; }"), "runtime");
  assertStringIncludes(r.error.message, "plain string");
});

Deno.test("6.3-a results: undefined becomes null; plain JSON round-trips", async () => {
  assertEquals(assertOk(await run("async () => {}")).result, null);
  assertEquals(assertOk(await run("async () => ({ a: [1, 2, { b: null }], s: 'ü', t: true })")).result, { a: [1, 2, { b: null }], s: "ü", t: true });
});

Deno.test("6.3-b results that cannot be serialized fail as serialization", async () => {
  assertFail(await run("async () => { const a: any = {}; a.self = a; return a; }"), "serialization");
  assertFail(await run("async () => 10n"), "serialization");
});

Deno.test("6.3-c console output is captured in order as logs, separate from the result", async () => {
  const r = assertOk(await run("async () => { console.log('one', 2); console.warn('three'); return 'r'; }"));
  assertEquals(r.result, "r");
  assertEquals(r.logs.length, 2);
  assertStringIncludes(r.logs[0], "one 2");
  assertStringIncludes(r.logs[1], "three");
});

Deno.test("6.2-a only tool namespaces are added to the global scope; a call count and duration are always reported", async () => {
  const r = assertOk(await run("async () => [typeof notes, typeof tasks, typeof notes.createNote, typeof tasks.listTasks]"));
  assertEquals(r.result, ["object", "object", "function", "function"]);
  assertEquals(r.toolCalls, 0);
  assert(r.durationMs >= 0);
});
