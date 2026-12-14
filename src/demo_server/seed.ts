// Seed data for the demo server (spec section 8.2). The independent reference copy used by the tests
// lives in tests/support/seed.ts; the demo-server test checks that both agree exactly.

export const TOPICS = ["meeting", "idea", "recipe", "travel", "budget", "reading", "garden", "fitness"] as const;
export const SENTENCES = [
  "We agreed to review the plan again after the holidays and share a short summary with everyone involved.",
  "A quick sketch of the idea is attached, and the next step is to test it with two or three real examples.",
  "Remember to double-check the quantities, and keep a copy of the final version somewhere easy to find.",
  "The trip needs a rough budget, a list of places to see, and a backup plan in case the weather turns.",
  "Compare this month against the last three months and write down anything that looks unusual or surprising.",
  "Finish the next chapter, jot down three questions, and bring them to the group discussion on Friday.",
  "Water early in the morning, check the soil, and move the pots that are not getting enough sunlight.",
  "Three short sessions this week is enough; the goal is a steady routine rather than a perfect one.",
] as const;

export interface Note {
  id: string; title: string; body: string; tags: string[]; pinned: boolean; createdAt: string; updatedAt: string;
}
export interface Task {
  id: string; title: string; noteId: string | null; priority: "low" | "medium" | "high";
  status: "open" | "done"; due: string | null;
}

const pad = (n: number, width = 3) => String(n).padStart(width, "0");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function seedNotes(): Note[] {
  const notes: Note[] = [];
  for (let i = 1; i <= 40; i++) {
    const topic = TOPICS[(i - 1) % 8];
    const tags: string[] = [topic];
    if (i % 5 === 0) tags.push("archive");
    if (i % 3 === 0) tags.push("urgent");
    const body = "Note " + pad(i) + " (" + topic + "). " + Array.from({ length: 6 }, (_, k) => SENTENCES[(i + k) % 8]).join(" ");
    const createdAt = "2026-12-" + pad(((i - 1) % 28) + 1, 2) + "T09:00:00Z";
    notes.push({ id: "n_" + pad(i), title: "Note " + pad(i) + ": " + cap(topic), body, tags, pinned: i % 10 === 0, createdAt, updatedAt: createdAt });
  }
  return notes;
}

export function seedTasks(): Task[] {
  const tasks: Task[] = [];
  for (let j = 1; j <= 60; j++) {
    tasks.push({
      id: "t_" + pad(j),
      title: "Follow up " + pad(j),
      noteId: "n_" + pad(((j * 7) % 40) + 1),
      priority: (["low", "medium", "high"] as const)[j % 3],
      status: j % 4 === 0 ? "done" : "open",
      due: "2027-01-" + pad(((j - 1) % 28) + 1, 2),
    });
  }
  return tasks;
}
