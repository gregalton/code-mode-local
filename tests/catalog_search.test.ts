// Spec sections 4 (catalog and wrappers) and 5 (search).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { buildCatalog, renderDeclarations } from "../src/catalog.ts";
import { searchCatalog } from "../src/search.ts";
import { fixtureTools, norm } from "./support/fixtures.ts";
import { denoCheck } from "./support/tscheck.ts";
import type { UpstreamTool } from "../src/types.ts";

const emptyObj = { type: "object", properties: {} };
const t = (server: string, name: string, extra: Partial<UpstreamTool> = {}): UpstreamTool => ({ server, name, inputSchema: emptyObj, ...extra });

Deno.test("4.1-a names: snake and kebab case become camelCase; type names are Pascal case with namespace prefix", () => {
  const [e] = buildCatalog([t("my-server", "get_note")]).entries;
  assertEquals(e.namespace, "my_server");
  assertEquals(e.fn, "getNote");
  assertEquals(e.qualifiedName, "my_server.getNote");
  assertEquals(e.inputTypeName, "MyServerGetNoteInput");
  assertEquals(e.tool, "get_note");
  assertEquals(e.server, "my-server");
});

Deno.test("4.1-b collisions get a numeric suffix, deterministically (independent of input order)", () => {
  const a = buildCatalog([t("s", "get_note"), t("s", "get-note")]).entries;
  const b = buildCatalog([t("s", "get-note"), t("s", "get_note")]).entries;
  const map = (es: typeof a) => Object.fromEntries(es.map((e) => [e.tool, e.fn]));
  assertEquals(map(a), map(b));
  assertEquals(new Set(a.map((e) => e.fn)), new Set(["getNote", "getNote_2"]));
});

Deno.test("4.1-c unsafe identifiers: reserved-word namespace and leading digit", () => {
  const entries = buildCatalog([t("class", "x"), t("s", "3d_render")]).entries;
  assertEquals(entries.find((e) => e.server === "class")!.namespace, "class_");
  assertEquals(entries.find((e) => e.tool === "3d_render")!.fn, "_3dRender");
});

Deno.test("4.3-a signatures: required input is mandatory, all-optional input is optional, missing outputSchema is unknown", () => {
  const cat = buildCatalog(fixtureTools);
  const get = (q: string) => cat.entries.find((e) => e.qualifiedName === q)!;
  assertEquals(
    get("notes.getNote").signature,
    "notes.getNote(input: NotesGetNoteInput): Promise<unknown>",
  );
  assertEquals(get("notes.getNote").outputTypeName, "unknown");
  assertEquals(
    get("notes.listNotes").signature,
    "notes.listNotes(input?: NotesListNotesInput): Promise<unknown>",
  );
  assertEquals(
    get("notes.createNote").signature,
    "notes.createNote(input: NotesCreateNoteInput): Promise<NotesCreateNoteOutput>",
  );
  assertEquals(get("notes.createNote").requiredParams, ["title", "body"]);
  assertEquals(get("notes.createNote").paramNames.sort(), ["body", "tags", "title"]);
});

Deno.test("4.4-a rendered declarations type-check, group functions by namespace, and carry the input types", async () => {
  const cat = buildCatalog(fixtureTools);
  const text = renderDeclarations(cat.entries);
  assertStringIncludes(norm(text), "declare const notes:");
  assertStringIncludes(norm(text), "declare const tasks:");
  assertStringIncludes(norm(text), "interface NotesCreateNoteInput");
  assertEquals(await denoCheck(text), null);
});

// ---------- search (section 5) ----------
const cat = () => buildCatalog(fixtureTools);

Deno.test("5-a ranking: the best name match is first", () => {
  const r = searchCatalog(cat(), { query: "create note" });
  assertEquals(r.results[0].qualifiedName, "notes.createNote");
  assert(r.results.some((x) => x.qualifiedName === "tasks.createTask"));
  assert(r.results[0].score > r.results[1].score);
});

Deno.test("5-b name, description and parameter-name matches all count; unrelated tools are excluded", () => {
  const tag = searchCatalog(cat(), { query: "tag", limit: 20 });
  assertEquals(tag.results[0].qualifiedName, "notes.addTag");
  const names = tag.results.map((x) => x.qualifiedName);
  assert(names.includes("notes.listNotes"), "matches through its tag parameter and description");
  assert(!names.includes("tasks.completeTask"));
  const done = searchCatalog(cat(), { query: "done" });
  assertEquals(done.results.map((x) => x.qualifiedName), ["tasks.completeTask"]);
});

Deno.test("5-c ties break alphabetically by qualified name; results are deterministic", () => {
  const a = searchCatalog(cat(), { query: "list" });
  const b = searchCatalog(cat(), { query: "list" });
  assertEquals(a, b);
  for (let i = 1; i < a.results.length; i++) {
    const p = a.results[i - 1], q = a.results[i];
    assert(p.score > q.score || (p.score === q.score && p.qualifiedName < q.qualifiedName));
  }
});

Deno.test("5-d server filter, limit and total", () => {
  const onlyTasks = searchCatalog(cat(), { query: "list", server: "tasks" });
  assertEquals(onlyTasks.results.map((x) => x.qualifiedName), ["tasks.listTasks"]);
  const limited = searchCatalog(cat(), { query: "note", limit: 2 });
  assertEquals(limited.returned, 2);
  assert(limited.total > 2);
});

Deno.test("5-e exact lookup by qualified name, bare function name or original tool name returns full declarations", () => {
  for (const tool of ["notes.getNote", "getNote", "get_note"]) {
    const r = searchCatalog(cat(), { tool });
    assertEquals(r.results.map((x) => x.qualifiedName), ["notes.getNote"], tool);
    assertStringIncludes(norm(r.declarations), "interface NotesGetNoteInput");
  }
});

Deno.test("5-f no match: empty results, and a hint that names the available servers", () => {
  const r = searchCatalog(cat(), { query: "zzzzzz" });
  assertEquals(r.results, []);
  assertEquals(r.total, 0);
  assert(r.hint && r.hint.includes("notes") && r.hint.includes("tasks"));
});

Deno.test("5-g declarations are deduplicated and only cover the returned results; servers overview is always present", () => {
  const r = searchCatalog(cat(), { query: "create", limit: 5 });
  const text = norm(r.declarations);
  assertEquals((text.match(/interface NotesCreateNoteInput/g) ?? []).length, 1);
  assert(!text.includes("NotesGetNoteInput"));
  assertEquals(r.servers.sort((a, b) => a.name.localeCompare(b.name)), [{ name: "notes", toolCount: 4 }, { name: "tasks", toolCount: 3 }]);
});

Deno.test("5-h empty query lists tools alphabetically up to the limit (discovery entry point)", () => {
  const r = searchCatalog(cat(), { limit: 3 });
  assertEquals(r.results.map((x) => x.qualifiedName), ["notes.addTag", "notes.createNote", "notes.getNote"]);
  assertEquals(r.total, 7);
});
