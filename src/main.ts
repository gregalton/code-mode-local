import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildCatalog } from "./catalog.ts";
import { parseConfig } from "./config.ts";
import { createHarnessServer } from "./harness.ts";
import { connectUpstreams } from "./upstream.ts";

// Spec section 3: 'deno run src/main.ts --config <file>' starts an MCP server on stdio exposing search and execute.
// stdout carries only MCP frames; everything else goes to stderr.

function die(message: string): never {
  console.error("code-mode: " + message);
  Deno.exit(1);
}

const i = Deno.args.indexOf("--config");
if (i < 0 || !Deno.args[i + 1]) die("usage: deno run src/main.ts --config <config.json>");

let config;
try {
  const path = Deno.args[i + 1];
  config = parseConfig(await Deno.readTextFile(path), path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}

let upstreams;
try {
  upstreams = await connectUpstreams(config.upstreams);
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}

const catalog = buildCatalog(upstreams.tools);
const server = createHarnessServer({ catalog, callTool: upstreams.callTool, limits: config.limits });
server.onclose = async () => {
  await upstreams.close();
  Deno.exit(0);
};
await server.connect(new StdioServerTransport());
// Exit when the client goes away (stdin closed), so no process is left behind.
process.stdin.on("end", () => server.close());
console.error("code-mode: ready, " + catalog.entries.length + " tools from " + config.upstreams.length + " server(s)");
