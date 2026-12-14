// Guards that hold from day one: no paid APIs, no secrets, no personal data in the repo; seed numbers pinned.
import { assert, assertEquals } from "@std/assert";
import { ROOT } from "./support/mcp.ts";
import { expectedWeeklyReview, seedNotes, seedTasks } from "./support/seed.ts";
import { WEEKLY_REVIEW_CODE, WRONG_WEEKLY_REVIEW_CODE } from "./support/reference_code.ts";

async function* files(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = dir + "/" + e.name;
    if (e.isDirectory) yield* files(p);
    else if (/\.(ts|json|md)$/.test(e.name)) yield p;
  }
}

Deno.test("P1 no paid API endpoints or API-key variables anywhere in src, tests or examples", async () => {
  const banned = /api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis|x\.ai\/v1|ANTHROPIC_API_KEY|OPENAI_API_KEY|XAI_API_KEY|GEMINI_API_KEY/;
  for (const dir of ["src", "examples"]) for await (const f of files(ROOT + dir)) assert(!banned.test(await Deno.readTextFile(f)), f);
  for await (const f of files(ROOT + "tests")) {
    if (f.endsWith("policy_and_seed.test.ts")) continue;
    assert(!banned.test(await Deno.readTextFile(f)), f);
  }
});

Deno.test("P2 no credentials, personal email addresses or non-loopback IP addresses in src, tests or examples", async () => {
  for (const dir of ["src", "tests", "examples"]) {
    for await (const f of files(ROOT + dir)) {
      if (f.endsWith("policy_and_seed.test.ts")) continue;
      const text = await Deno.readTextFile(f);
      assert(!/sk-[A-Za-z0-9]{20,}|Bearer [A-Za-z0-9._-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY/.test(text), "credential-like text in " + f);
      assert(!/@(gmail|outlook|yahoo|icloud)\.com/i.test(text), "personal email in " + f);
      const ips = (text.match(/\b\d{1,3}(\.\d{1,3}){3}\b/g) ?? []).filter((ip) => !ip.startsWith("127.") && ip !== "0.0.0.0");
      assertEquals(ips, [], "IP address in " + f);
    }
  }
});

Deno.test("P3 seed pins the numbers the spec quotes (40 notes, 60 tasks, 13 urgent, 5 matches)", () => {
  assertEquals(seedNotes().length, 40);
  assertEquals(seedTasks().length, 60);
  assertEquals(seedNotes().filter((n) => n.tags.includes("urgent")).length, 13);
  assertEquals(seedNotes().filter((n) => n.pinned).length, 4);
  assertEquals(expectedWeeklyReview().map((r) => r.id), ["n_006", "n_012", "n_015", "n_027", "n_036"]);
  assert(seedNotes()[0].body.length > 400, "bodies are long enough to make tool results realistic");
  assertEquals(new Set(seedNotes().map((n) => n.id)).size, 40);
});

Deno.test("P4 the deliberately wrong reference code really differs from the right one", () => {
  assert(WRONG_WEEKLY_REVIEW_CODE !== WEEKLY_REVIEW_CODE);
});
