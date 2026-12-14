// The code a model is expected to write for the benchmark task (spec section 9.2). Used by the end-to-end
// and measurement tests, and shown in the guide. Namespace "workspace" is the demo server's alias.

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

/** Same task, deliberately wrong (forgets to filter on high priority). Must invalidate a measurement. */
export const WRONG_WEEKLY_REVIEW_CODE = WEEKLY_REVIEW_CODE.replace(
  ".filter((t) => t.priority === \"high\").length",
  ".length",
);
