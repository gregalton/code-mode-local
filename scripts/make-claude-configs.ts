// Writes the MCP config files the runbook uses (docs/run-the-comparison.md) into results/claude-configs/,
// with absolute paths for this checkout. Those files are git-ignored because they contain local paths.

const root = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");
const outDir = root + "/results/claude-configs";
await Deno.mkdir(outDir, { recursive: true });

const demo = { command: "deno", args: ["run", "--no-prompt", "--allow-env", "--allow-read", root + "/src/demo_server/main.ts"] };
const harness = {
  command: "deno",
  args: ["run", "--no-prompt", "--allow-env", "--allow-read", "--allow-run=deno", root + "/src/main.ts", "--config", root + "/examples/code-mode.config.json"],
};

await Deno.writeTextFile(outDir + "/classic.mcp.json", JSON.stringify({ mcpServers: { "notes-demo": demo } }, null, 2) + "\n");
await Deno.writeTextFile(outDir + "/codemode.mcp.json", JSON.stringify({ mcpServers: { "code-mode": harness } }, null, 2) + "\n");
console.log("Wrote " + outDir + "/classic.mcp.json and codemode.mcp.json");
