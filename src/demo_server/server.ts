import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { type Note, seedNotes, seedTasks, type Task } from "./seed.ts";
import { validate } from "./validate.ts";

// Spec section 8: a local, free, deterministic notes-and-tasks MCP server. In-memory state, fixed clock, no network.

const CLOCK = "2027-01-01T00:00:00Z";

type Schema = Record<string, unknown>;
export interface ToolDef { name: string; description: string; inputSchema: Schema; outputSchema: Schema }
interface Handler { def: ToolDef; run: (args: Record<string, unknown>, store: Store) => unknown }

class NotFound extends Error {}
interface CallRequest { params: { name: string; arguments?: Record<string, unknown> } }

const str = (description: string) => ({ type: "string", description });
const obj = (properties: Schema, required: string[] = []): Schema => ({ type: "object", properties, ...(required.length ? { required } : {}) });
const pageProps = {
  limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum items to return (default 20, at most 100)" },
  offset: { type: "integer", minimum: 0, description: "Items to skip (default 0)" },
};
const PRIORITY = { type: "string", enum: ["low", "medium", "high"] };

const defs = {
  Note: obj({
    id: { type: "string" }, title: { type: "string" }, body: { type: "string" },
    tags: { type: "array", items: { type: "string" } }, pinned: { type: "boolean" },
    createdAt: { type: "string" }, updatedAt: { type: "string" },
  }, ["id", "title", "body", "tags", "pinned", "createdAt", "updatedAt"]),
  Task: obj({
    id: { type: "string" }, title: { type: "string" }, noteId: { type: ["string", "null"] }, priority: PRIORITY,
    status: { type: "string", enum: ["open", "done"] }, due: { type: ["string", "null"] },
  }, ["id", "title", "noteId", "priority", "status", "due"]),
};
const ref = (name: string) => ({ $ref: "#/$defs/" + name });
const withDefs = (s: Schema, ...names: ("Note" | "Task")[]): Schema => ({
  ...s, $defs: Object.fromEntries(names.map((n) => [n, defs[n]])),
});
const noteOut: Schema = defs.Note; // MCP requires an object at the root of an outputSchema, so no top-level $ref
const taskOut: Schema = defs.Task;
const notesPage = withDefs(obj({ notes: { type: "array", items: ref("Note") }, total: { type: "integer" } }, ["notes", "total"]), "Note");
const tasksPage = withDefs(obj({ tasks: { type: "array", items: ref("Task") }, total: { type: "integer" } }, ["tasks", "total"]), "Task");
const deletedOut = obj({ deleted: { type: "boolean" }, id: { type: "string" } }, ["deleted", "id"]);
const ID = str("The id, for example n_001");

export class Store {
  notes: Note[] = seedNotes();
  tasks: Task[] = seedTasks();
  nextNote = 41;
  nextTask = 61;

  note(id: unknown): Note {
    const n = this.notes.find((x) => x.id === id);
    if (!n) throw new NotFound("Note " + id + " not found");
    return n;
  }
  task(id: unknown): Task {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new NotFound("Task " + id + " not found");
    return t;
  }
}

const cleanTag = (t: unknown) => String(t).trim().toLowerCase();
const page = <T>(items: T[], a: Record<string, unknown>) => {
  const offset = (a.offset as number | undefined) ?? 0;
  const limit = (a.limit as number | undefined) ?? 20;
  return { items: items.slice(offset, offset + limit), total: items.length };
};
const pad3 = (n: number) => String(n).padStart(3, "0");

const handlers: Handler[] = [
  {
    def: { name: "list_notes", description: "List notes, ordered by id. Optionally filter by tag or pinned state. Returns one page and the total count.",
      inputSchema: obj({ tag: str("Only notes that have this tag"), pinned: { type: "boolean", description: "Only pinned (true) or unpinned (false) notes" }, ...pageProps }), outputSchema: notesPage },
    run: (a, s) => {
      let list = s.notes;
      if (a.tag !== undefined) list = list.filter((n) => n.tags.includes(cleanTag(a.tag)));
      if (a.pinned !== undefined) list = list.filter((n) => n.pinned === a.pinned);
      const p = page(list, a);
      return { notes: p.items, total: p.total };
    },
  },
  {
    def: { name: "get_note", description: "Fetch one note by id, including its full body.", inputSchema: obj({ id: ID }, ["id"]), outputSchema: noteOut },
    run: (a, s) => s.note(a.id),
  },
  {
    def: { name: "create_note", description: "Create a note with a title, a body and optional tags. Returns the new note with its id.",
      inputSchema: obj({ title: str("Short title"), body: str("Note text"), tags: { type: "array", items: { type: "string" }, description: "Optional tags" } }, ["title", "body"]), outputSchema: noteOut },
    run: (a, s) => {
      const note: Note = {
        id: "n_" + pad3(s.nextNote++), title: a.title as string, body: a.body as string,
        tags: [...new Set(((a.tags as string[] | undefined) ?? []).map(cleanTag))], pinned: false, createdAt: CLOCK, updatedAt: CLOCK,
      };
      s.notes.push(note);
      return note;
    },
  },
  {
    def: { name: "update_note", description: "Change the title and/or body of a note. Fields you leave out stay as they are.",
      inputSchema: obj({ id: ID, title: str("New title"), body: str("New body") }, ["id"]), outputSchema: noteOut },
    run: (a, s) => {
      const n = s.note(a.id);
      if (a.title !== undefined) n.title = a.title as string;
      if (a.body !== undefined) n.body = a.body as string;
      n.updatedAt = CLOCK;
      return n;
    },
  },
  {
    def: { name: "delete_note", description: "Delete a note. Tasks that pointed at it are kept and unlinked.", inputSchema: obj({ id: ID }, ["id"]), outputSchema: deletedOut },
    run: (a, s) => {
      const n = s.note(a.id);
      s.notes = s.notes.filter((x) => x !== n);
      for (const t of s.tasks) if (t.noteId === n.id) t.noteId = null;
      return { deleted: true, id: n.id };
    },
  },
  {
    def: { name: "search_notes", description: "Find notes whose title or body contains the text (case-insensitive). Returns one page and the total count.",
      inputSchema: obj({ text: str("Text to look for"), ...pageProps }, ["text"]), outputSchema: notesPage },
    run: (a, s) => {
      const needle = String(a.text).toLowerCase();
      const p = page(s.notes.filter((n) => n.title.toLowerCase().includes(needle) || n.body.toLowerCase().includes(needle)), a);
      return { notes: p.items, total: p.total };
    },
  },
  {
    def: { name: "add_tag", description: "Add a tag to a note. Tags are trimmed and lower-cased; adding a tag twice changes nothing.",
      inputSchema: obj({ id: ID, tag: str("The tag to add") }, ["id", "tag"]), outputSchema: noteOut },
    run: (a, s) => {
      const n = s.note(a.id);
      const tag = cleanTag(a.tag);
      if (!n.tags.includes(tag)) n.tags.push(tag);
      n.updatedAt = CLOCK;
      return n;
    },
  },
  {
    def: { name: "remove_tag", description: "Remove a tag from a note.", inputSchema: obj({ id: ID, tag: str("The tag to remove") }, ["id", "tag"]), outputSchema: noteOut },
    run: (a, s) => {
      const n = s.note(a.id);
      const tag = cleanTag(a.tag);
      n.tags = n.tags.filter((t) => t !== tag);
      n.updatedAt = CLOCK;
      return n;
    },
  },
  {
    def: { name: "list_tags", description: "List every tag in use with the number of notes that have it, sorted by tag.", inputSchema: obj({}),
      outputSchema: obj({ tags: { type: "array", items: obj({ tag: { type: "string" }, count: { type: "integer" } }, ["tag", "count"]) } }, ["tags"]) },
    run: (_a, s) => {
      const counts = new Map<string, number>();
      for (const n of s.notes) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      return { tags: [...counts].map(([tag, count]) => ({ tag, count })).sort((x, y) => (x.tag < y.tag ? -1 : x.tag > y.tag ? 1 : 0)) };
    },
  },
  {
    def: { name: "pin_note", description: "Pin or unpin a note.", inputSchema: obj({ id: ID, pinned: { type: "boolean", description: "true to pin, false to unpin" } }, ["id", "pinned"]), outputSchema: noteOut },
    run: (a, s) => {
      const n = s.note(a.id);
      n.pinned = a.pinned as boolean;
      n.updatedAt = CLOCK;
      return n;
    },
  },
  {
    def: { name: "list_tasks", description: "List tasks, ordered by id. Optionally filter by status, note or priority. Returns one page and the total count.",
      inputSchema: obj({ status: { type: "string", enum: ["open", "done"], description: "Only tasks with this status" }, noteId: str("Only tasks linked to this note"), priority: PRIORITY, ...pageProps }), outputSchema: tasksPage },
    run: (a, s) => {
      let list = s.tasks;
      if (a.status !== undefined) list = list.filter((t) => t.status === a.status);
      if (a.noteId !== undefined) list = list.filter((t) => t.noteId === a.noteId);
      if (a.priority !== undefined) list = list.filter((t) => t.priority === a.priority);
      const p = page(list, a);
      return { tasks: p.items, total: p.total };
    },
  },
  {
    def: { name: "get_task", description: "Fetch one task by id.", inputSchema: obj({ id: str("The id, for example t_001") }, ["id"]), outputSchema: taskOut },
    run: (a, s) => s.task(a.id),
  },
  {
    def: { name: "create_task", description: "Create a task, optionally linked to a note. Priority defaults to medium. Returns the new task with its id.",
      inputSchema: obj({ title: str("What to do"), noteId: str("Note to link, optional"), priority: PRIORITY, due: str("Due date, YYYY-MM-DD") }, ["title"]), outputSchema: taskOut },
    run: (a, s) => {
      if (a.noteId !== undefined) s.note(a.noteId);
      const t: Task = {
        id: "t_" + pad3(s.nextTask++), title: a.title as string, noteId: (a.noteId as string | undefined) ?? null,
        priority: (a.priority as Task["priority"] | undefined) ?? "medium", status: "open", due: (a.due as string | undefined) ?? null,
      };
      s.tasks.push(t);
      return t;
    },
  },
  {
    def: { name: "update_task", description: "Change fields of a task. Fields you leave out stay as they are.",
      inputSchema: obj({ id: str("The id, for example t_001"), title: str("New title"), priority: PRIORITY, due: str("New due date, YYYY-MM-DD"), noteId: str("Note to link") }, ["id"]), outputSchema: taskOut },
    run: (a, s) => {
      const t = s.task(a.id);
      if (a.noteId !== undefined) t.noteId = s.note(a.noteId).id;
      if (a.title !== undefined) t.title = a.title as string;
      if (a.priority !== undefined) t.priority = a.priority as Task["priority"];
      if (a.due !== undefined) t.due = a.due as string;
      return t;
    },
  },
  {
    def: { name: "complete_task", description: "Mark a task as done.", inputSchema: obj({ id: str("The id, for example t_001") }, ["id"]), outputSchema: taskOut },
    run: (a, s) => {
      const t = s.task(a.id);
      t.status = "done";
      return t;
    },
  },
  {
    def: { name: "delete_task", description: "Delete a task.", inputSchema: obj({ id: str("The id, for example t_001") }, ["id"]), outputSchema: deletedOut },
    run: (a, s) => {
      const t = s.task(a.id);
      s.tasks = s.tasks.filter((x) => x !== t);
      return { deleted: true, id: t.id };
    },
  },
  {
    def: { name: "link_task_to_note", description: "Link an existing task to a note.", inputSchema: obj({ taskId: str("Task id"), noteId: str("Note id") }, ["taskId", "noteId"]), outputSchema: taskOut },
    run: (a, s) => {
      const t = s.task(a.taskId);
      t.noteId = s.note(a.noteId).id;
      return t;
    },
  },
];

const WORDS = ["inventory", "calendar", "invoice", "contact", "shipment", "ticket", "report", "schedule", "receipt", "catalog", "survey", "roster"];
const VERBS = ["Look up", "Update", "Archive", "Export", "Summarize", "Validate", "Reconcile", "Duplicate"];

/** Spec section 8.3: padding tools for the scaling measurement. They do nothing useful. */
export function fillerHandlers(count: number): Handler[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const noun = WORDS[n % WORDS.length], verb = VERBS[n % VERBS.length];
    return {
      def: {
        name: "filler_" + pad3(n),
        description: verb + " an " + noun + " record in the sample back office system. Accepts an id, an optional region and an optional include flag. Returns a short status object.",
        inputSchema: obj({ id: str("Record id"), region: str("Optional region code"), includeHistory: { type: "boolean", description: "Include the change history" } }, ["id"]),
        outputSchema: obj({ ok: { type: "boolean" } }, ["ok"]),
      },
      run: () => ({ ok: true }),
    };
  });
}

/** The tools/list array exactly as the server reports it. */
export function listToolDefinitions(fillerTools = 0): ToolDef[] {
  return [...handlers, ...fillerHandlers(fillerTools)].map((h) => h.def);
}

export function createDemoServer(options: { fillerTools?: number } = {}): Server {
  const all = [...handlers, ...fillerHandlers(options.fillerTools ?? 0)];
  const store = new Store();
  const server = new Server({ name: "demo-notes-tasks", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: all.map((h) => h.def) }));
  server.setRequestHandler(CallToolRequestSchema, (req: CallRequest) => {
    const h = all.find((x) => x.def.name === req.params.name);
    const fail = (message: string) => ({ isError: true, content: [{ type: "text" as const, text: message }] });
    if (!h) return fail("Unknown tool " + req.params.name);
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    const problem = validate(h.def.inputSchema, args);
    if (problem) return fail("Invalid input: " + problem);
    try {
      const out = h.run(args, store) as Record<string, unknown>;
      return { content: [{ type: "text" as const, text: JSON.stringify(out) }], structuredContent: out };
    } catch (e) {
      if (e instanceof NotFound) return fail(e.message);
      throw e;
    }
  });
  return server;
}
