import type { UpstreamTool } from "../../src/types.ts";

/** Small two-server catalog used by the catalog and search tests. Descriptions are chosen so rankings are unambiguous. */
export const fixtureTools: UpstreamTool[] = [
  {
    server: "notes", name: "create_note", description: "Create a new note with a title and body",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
      required: ["title", "body"],
    },
    outputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    server: "notes", name: "get_note", description: "Fetch one note by id",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    server: "notes", name: "list_notes", description: "List notes, optionally filtered by tag",
    inputSchema: { type: "object", properties: { tag: { type: "string" }, limit: { type: "integer" } } },
  },
  {
    server: "notes", name: "add_tag", description: "Attach a tag to a note",
    inputSchema: { type: "object", properties: { id: { type: "string" }, tag: { type: "string" } }, required: ["id", "tag"] },
  },
  {
    server: "tasks", name: "create_task", description: "Create a task",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, priority: { type: "string", enum: ["low", "medium", "high"] }, due: { type: "string" } },
      required: ["title"],
    },
  },
  {
    server: "tasks", name: "list_tasks", description: "List tasks filtered by status",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["open", "done"] }, noteId: { type: "string" } },
    },
  },
  {
    server: "tasks", name: "complete_task", description: "Mark a task as done",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

export const norm = (s: string) => s.replace(/\s+/g, " ").trim();
