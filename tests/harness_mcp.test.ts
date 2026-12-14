// Spec section 3: the harness is an MCP server with exactly two tools, and a fixed context footprint.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { listTools, call, connect, demoUpstream, jsonOf, startHarness, textOf, ROOT, writeConfig } from "./support/mcp.ts";
import { countTokens } from "../src/tokens.ts";

Deno.test("3.1-a tools/list is exactly search and execute, each taking small inputs", async () => {
  const h = await startHarness([demoUpstream()]);
  try {
    const tools = await listTools(h);
    assertEquals(tools.map((t) => t.name).sort(), ["execute", "search"]);
    const search = tools.find((t) => t.name === "search")!;
    const exec = tools.find((t) => t.name === "execute")!;
    assertEquals(Object.keys((search.inputSchema.properties ?? {})).sort(), ["limit", "query", "server", "tool"]);
    assertEquals(Object.keys((exec.inputSchema.properties ?? {})).sort(), ["code"]);
    assertEquals(exec.inputSchema.required, ["code"]);
  } finally {
    await h.close();
  }
});

Deno.test("3.1-b the definition footprint is small and does not change with the number of upstream tools", async () => {
  const sizes: string[] = [];
  for (const filler of [0, 200]) {
    const h = await startHarness([demoUpstream("workspace", filler ? ["--filler-tools", String(filler)] : [])]);
    try {
      sizes.push(JSON.stringify(await listTools(h)));
    } finally {
      await h.close();
    }
  }
  assertEquals(sizes[0], sizes[1], "identical definitions for 17 tools and 217 tools");
  assert(countTokens(sizes[0]) <= 500, "budget: 500 tokens, got " + countTokens(sizes[0]));
});

Deno.test("3.2-a search over MCP returns JSON text with results, declarations and the server overview", async () => {
  const h = await startHarness([demoUpstream()]);
  try {
    const r = await call(h, "search", { query: "pin note" });
    assert(!r.isError);
    const body = jsonOf(r);
    assertEquals(body.results[0].qualifiedName, "workspace.pinNote");
    assertStringIncludes(body.declarations, "WorkspacePinNoteInput");
    assertEquals(body.servers, [{ name: "workspace", toolCount: 17 }]);
  } finally {
    await h.close();
  }
});

Deno.test("3.3-a execute over MCP: success is isError false with ok:true JSON; failure is isError true with ok:false JSON", async () => {
  const h = await startHarness([demoUpstream()]);
  try {
    const good = await call(h, "execute", { code: "async () => 1 + 1" });
    assert(!good.isError);
    assertEquals(jsonOf(good).ok, true);
    assertEquals(jsonOf(good).result, 2);
    const bad = await call(h, "execute", { code: "async () => await workspace.getNote({ id: 'n_999' })" });
    assertEquals(bad.isError, true);
    const body = jsonOf(bad);
    assertEquals(body.ok, false);
    assertEquals(body.error.kind, "tool_error");
    assertStringIncludes(body.error.message, "n_999");
  } finally {
    await h.close();
  }
});

Deno.test("3.4-a several upstream servers share one catalog under their own namespaces", async () => {
  const h = await startHarness([demoUpstream("alpha"), demoUpstream("beta")]);
  try {
    const body = jsonOf(await call(h, "search", {}));
    assertEquals(body.servers.map((s: { name: string }) => s.name).sort(), ["alpha", "beta"]);
    const both = jsonOf(await call(h, "execute", { code: "async () => [(await alpha.listNotes({})).total, (await beta.listNotes({})).total]" }));
    assertEquals(both.result, [40, 40]);
  } finally {
    await h.close();
  }
});

Deno.test("3.5-a a broken upstream makes the harness fail fast with a message that names it", async () => {
  const config = await writeConfig([{ name: "ghost", command: "deno", args: ["run", "--no-prompt", ROOT + "does-not-exist.ts"] }]);
  let message = "";
  try {
    const c = await connect("deno", ["run", "--no-prompt", "--allow-env", "--allow-read", "--allow-run=deno", ROOT + "src/main.ts", "--config", config]);
    // If it connected, it must at least say what is wrong when asked.
    message = textOf(await call(c, "search", {}));
    await c.close();
  } catch (e) {
    message = (e as Error).message;
  }
  assertStringIncludes(message, "ghost");
});
