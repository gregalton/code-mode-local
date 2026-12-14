// Spec section 8: the demo MCP server (17 tools, deterministic, no keys, no network).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { listTools, call, jsonOf, startDemoServer, textOf } from "./support/mcp.ts";
import { expectedWeeklyReview, seedNotes, seedTasks } from "./support/seed.ts";

const TOOL_NAMES = [
  "add_tag", "complete_task", "create_note", "create_task", "delete_note", "delete_task", "get_note", "get_task",
  "link_task_to_note", "list_notes", "list_tags", "list_tasks", "pin_note", "remove_tag", "search_notes", "update_note", "update_task",
];

Deno.test("8.1-a exactly the 17 specified tools, each with a description, an input schema and an output schema", async () => {
  const s = await startDemoServer();
  try {
    const tools = await listTools(s);
    assertEquals(tools.map((t) => t.name).sort(), TOOL_NAMES);
    for (const t of tools) {
      assert(t.description && t.description.length > 10, t.name + " needs a description");
      assertEquals(t.inputSchema.type, "object", t.name);
      assert(t.outputSchema, t.name + " needs an outputSchema so wrappers are typed");
    }
  } finally {
    await s.close();
  }
});

Deno.test("8.1-b --filler-tools N adds N deterministic extra tools for the scaling measurement", async () => {
  const s = await startDemoServer(["--filler-tools", "50"]);
  try {
    const tools = await listTools(s);
    assertEquals(tools.length, 67);
    assert(tools.some((t) => t.name === "filler_001") && tools.some((t) => t.name === "filler_050"));
  } finally {
    await s.close();
  }
});

Deno.test("8.2-a seed data matches the reference seed exactly (40 notes, 60 tasks)", async () => {
  const s = await startDemoServer();
  try {
    const notes = jsonOf(await call(s, "list_notes", { limit: 100 }));
    assertEquals(notes.total, 40);
    assertEquals(notes.notes, seedNotes());
    const tasks = jsonOf(await call(s, "list_tasks", { limit: 100 }));
    assertEquals(tasks.total, 60);
    assertEquals(tasks.tasks, seedTasks());
    assertEquals(jsonOf(await call(s, "get_note", { id: "n_021" })), seedNotes()[20]);
  } finally {
    await s.close();
  }
});

Deno.test("8.2-b results arrive as structuredContent matching the outputSchema, and as JSON text for older clients", async () => {
  const s = await startDemoServer();
  try {
    const r = await s.client.callTool({ name: "get_note", arguments: { id: "n_001" } }) as { structuredContent?: { id: string } };
    assertEquals(r.structuredContent?.id, "n_001");
    assertEquals(jsonOf(r as never).id, "n_001");
  } finally {
    await s.close();
  }
});

Deno.test("8.3-a filters, pagination and ordering: list_notes by tag, pinned, limit and offset", async () => {
  const s = await startDemoServer();
  try {
    const urgent = jsonOf(await call(s, "list_notes", { tag: "urgent", limit: 100 }));
    assertEquals(urgent.total, 13);
    assertEquals(urgent.notes[0].id, "n_003");
    const page = jsonOf(await call(s, "list_notes", { limit: 5, offset: 10 }));
    assertEquals(page.notes.map((n: { id: string }) => n.id), ["n_011", "n_012", "n_013", "n_014", "n_015"]);
    assertEquals(page.total, 40);
    assertEquals(jsonOf(await call(s, "list_notes", { pinned: true, limit: 100 })).total, 4);
    assertEquals(jsonOf(await call(s, "list_notes", {})).notes.length, 20, "default limit is 20");
  } finally {
    await s.close();
  }
});

Deno.test("8.3-b mutations: create assigns the next id and a fixed clock; tag, pin, complete, link and delete behave", async () => {
  const s = await startDemoServer();
  try {
    const created = jsonOf(await call(s, "create_note", { title: "Hello", body: "World", tags: ["Draft "] }));
    assertEquals(created.id, "n_041");
    assertEquals(created.tags, ["draft"], "tags are trimmed and lower-cased");
    assertEquals(created.createdAt, "2027-01-01T00:00:00Z");
    assertEquals(jsonOf(await call(s, "add_tag", { id: "n_041", tag: "review" })).tags, ["draft", "review"]);
    assertEquals(jsonOf(await call(s, "add_tag", { id: "n_041", tag: "review" })).tags, ["draft", "review"], "idempotent");
    assertEquals(jsonOf(await call(s, "remove_tag", { id: "n_041", tag: "draft" })).tags, ["review"]);
    assertEquals(jsonOf(await call(s, "pin_note", { id: "n_041", pinned: true })).pinned, true);
    assertEquals(jsonOf(await call(s, "search_notes", { text: "world" })).notes[0].id, "n_041");
    const task = jsonOf(await call(s, "create_task", { title: "Do it" }));
    assertEquals([task.id, task.priority, task.status, task.noteId], ["t_061", "medium", "open", null]);
    assertEquals(jsonOf(await call(s, "link_task_to_note", { taskId: "t_061", noteId: "n_041" })).noteId, "n_041");
    assertEquals(jsonOf(await call(s, "complete_task", { id: "t_061" })).status, "done");
    assertEquals(jsonOf(await call(s, "delete_task", { id: "t_061" })), { deleted: true, id: "t_061" });
    assertEquals(jsonOf(await call(s, "delete_note", { id: "n_041" })), { deleted: true, id: "n_041" });
    const tags = jsonOf(await call(s, "list_tags", {})).tags as { tag: string; count: number }[];
    assertEquals(tags.map((t) => t.tag), [...tags.map((t) => t.tag)].sort());
    assertEquals(tags.find((t) => t.tag === "urgent")!.count, 13);
  } finally {
    await s.close();
  }
});

Deno.test("8.4-a errors are readable and flagged isError: unknown ids and invalid input", async () => {
  const s = await startDemoServer();
  try {
    const missing = await call(s, "get_note", { id: "n_999" });
    assertEquals(missing.isError, true);
    assertStringIncludes(textOf(missing), "Note n_999 not found");
    const task = await call(s, "complete_task", { id: "t_999" });
    assertStringIncludes(textOf(task), "Task t_999 not found");
    const bad = await call(s, "create_task", { title: "x", priority: "urgent" });
    assertEquals(bad.isError, true);
    assertStringIncludes(textOf(bad), "priority");
  } finally {
    await s.close();
  }
});

Deno.test("8.5-a deterministic: two fresh servers give identical answers to the same call sequence", async () => {
  const outputs: string[] = [];
  for (let i = 0; i < 2; i++) {
    const s = await startDemoServer();
    try {
      outputs.push(textOf(await call(s, "create_note", { title: "A", body: "B" })) + textOf(await call(s, "list_tags", {})));
    } finally {
      await s.close();
    }
  }
  assertEquals(outputs[0], outputs[1]);
});

Deno.test("8.6-a the benchmark answer is what the reference computes: 5 notes, each with one open high-priority task", () => {
  const rows = expectedWeeklyReview();
  assertEquals(rows.map((r) => r.id), ["n_006", "n_012", "n_015", "n_027", "n_036"]);
});
