import { seedNotes, seedTasks } from "./demo_server/seed.ts";

// The benchmark task (spec section 9.2) and the code a model is expected to write for it.

export const TASK_PROMPT =
  "Find every note tagged urgent that has at least one open high-priority task. Pin each of those notes and add the tag review to it. " +
  "Return the list sorted by note id, each item as id, title and openHighTasks (the number of open high-priority tasks).";

export interface ReviewRow { id: string; title: string; openHighTasks: number }

/** The correct answer, computed straight from the seed data. */
export function expectedReview(): ReviewRow[] {
  const tasks = seedTasks();
  return seedNotes()
    .filter((n) => n.tags.includes("urgent"))
    .map((n) => ({
      id: n.id, title: n.title,
      openHighTasks: tasks.filter((t) => t.noteId === n.id && t.status === "open" && t.priority === "high").length,
    }))
    .filter((r) => r.openHighTasks > 0)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Code Mode: one execute call does the whole job. Namespace "workspace" is the demo server's alias. */
export const WEEKLY_REVIEW_CODE = `async () => {
  const urgent = await workspace.listNotes({ tag: "urgent", limit: 100 });
  const rows = await Promise.all(urgent.notes.map(async (n) => {
    const open = await workspace.listTasks({ noteId: n.id, status: "open" });
    return { id: n.id, title: n.title, openHighTasks: open.tasks.filter((t) => t.priority === "high").length };
  }));
  const hits = rows.filter((r) => r.openHighTasks > 0).sort((a, b) => a.id.localeCompare(b.id));
  await Promise.all(hits.flatMap((h) => [
    workspace.pinNote({ id: h.id, pinned: true }),
    workspace.addTag({ id: h.id, tag: "review" }),
  ]));
  return hits;
}`;
