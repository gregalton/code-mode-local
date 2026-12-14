// Turns the hand-filled results table (CSV) into results/observed.json for 'deno task measure --observed'.
// Usage: deno task observed results/observed-runs.csv
// Columns (header row required): mode,run,client,client_version,model_turns,tool_calls,answer_correct,wall_seconds,context_mcp_tokens,cost_usd,source,notes

const [input] = Deno.args;
if (!input) {
  console.error("usage: deno task observed <runs.csv>");
  Deno.exit(2);
}
const lines = (await Deno.readTextFile(input)).split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
const header = lines[0].split(",").map((h) => h.trim());
const need = ["mode", "client", "client_version", "model_turns", "tool_calls", "answer_correct", "source"];
for (const n of need) if (!header.includes(n)) throw new Error("observed csv: missing column " + n);

const runs = lines.slice(1).map((line, i) => {
  // Simple CSV: quote a field with double quotes if it contains a comma.
  const cells = [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) => (m[2] ?? m[1]).trim()).slice(0, header.length);
  const row = Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ""]));
  const yes = /^(yes|y|true|1)$/i.test(row.answer_correct);
  const no = /^(no|n|false|0)$/i.test(row.answer_correct);
  if (!yes && !no) throw new Error("observed csv: row " + (i + 1) + ": answer_correct must be yes or no");
  return {
    mode: row.mode, client: row.client, clientVersion: row.client_version,
    modelTurns: Number(row.model_turns), toolCalls: Number(row.tool_calls), answerCorrect: yes, source: row.source,
  };
});
await Deno.mkdir("results", { recursive: true });
await Deno.writeTextFile("results/observed.json", JSON.stringify({ runs }, null, 2) + "\n");
console.log("Wrote results/observed.json with " + runs.length + " runs. Next: deno task measure --observed results/observed.json");
