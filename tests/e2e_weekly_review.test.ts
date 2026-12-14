// Spec section 13: the whole story through the real harness, real demo server and real sandbox.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { call, demoUpstream, jsonOf, startHarness, textOf } from "./support/mcp.ts";
import { WEEKLY_REVIEW_CODE } from "./support/reference_code.ts";
import { expectedWeeklyReview } from "./support/seed.ts";

Deno.test("E2E-1 discover with search, do the whole task with one execute, verify the side effects", async () => {
  const h = await startHarness([demoUpstream("workspace")]);
  try {
    // Discovery: the model finds the functions it needs and gets their types.
    const found = jsonOf(await call(h, "search", { query: "list notes by tag" }));
    assertEquals(found.results[0].qualifiedName, "workspace.listNotes");
    const typed = jsonOf(await call(h, "search", { tool: "workspace.listTasks" }));
    assertStringIncludes(typed.declarations, "WorkspaceListTasksInput");
    assertStringIncludes(typed.declarations, "noteId");

    // The task: 13 notes looked at, 13 task lists fetched, 5 notes pinned and tagged = 24 upstream calls, 1 execute.
    const exec = await call(h, "execute", { code: WEEKLY_REVIEW_CODE });
    assert(!exec.isError, textOf(exec));
    const body = jsonOf(exec);
    assertEquals(body.result, expectedWeeklyReview());
    assertEquals(body.toolCalls, 24);

    // What the model sees is far smaller than what the tools returned.
    const modelVisibleBytes = new TextEncoder().encode(textOf(exec)).length;
    assert(body.toolResultBytes > 10 * modelVisibleBytes, `upstream ${body.toolResultBytes} bytes vs model-visible ${modelVisibleBytes}`);

    // Side effects really happened, in the upstream store.
    const check = jsonOf(await call(h, "execute", {
      code: "async () => (await workspace.listNotes({ tag: 'review', limit: 100 })).notes.map((n) => ({ id: n.id, pinned: n.pinned }))",
    }));
    assertEquals(check.result, expectedWeeklyReview().map((r) => ({ id: r.id, pinned: true })));
  } finally {
    await h.close();
  }
});

Deno.test("E2E-2 a mistake in the model's code comes back as a readable error, and a corrected retry works", async () => {
  const h = await startHarness([demoUpstream("workspace")]);
  try {
    const bad = await call(h, "execute", { code: "async () => await workspace.listNotes({ tag: 'urgent' }).notes.length" });
    assertEquals(bad.isError, true);
    const err = jsonOf(bad).error;
    assertEquals(err.kind, "runtime");
    assert(err.message.length > 0 && typeof err.line === "number");
    const good = jsonOf(await call(h, "execute", { code: "async () => (await workspace.listNotes({ tag: 'urgent' })).total" }));
    assertEquals(good.result, 13);
  } finally {
    await h.close();
  }
});

Deno.test("E2E-3 the sandbox cannot touch the machine even through the full stack", async () => {
  const h = await startHarness([demoUpstream("workspace")]);
  try {
    const r = await call(h, "execute", { code: "async () => await Deno.readTextFile('/etc/hostname')" });
    assertEquals(r.isError, true);
    assertEquals(jsonOf(r).error.kind, "permission_denied");
  } finally {
    await h.close();
  }
});
