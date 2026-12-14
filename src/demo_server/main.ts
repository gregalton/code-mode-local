import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDemoServer } from "./server.ts";

// Spec section 8: the demo notes-and-tasks MCP server on stdio. Optional flag: --filler-tools N.
const args = Deno.args;
const i = args.indexOf("--filler-tools");
const fillerTools = i >= 0 ? Number(args[i + 1]) : 0;
if (!Number.isInteger(fillerTools) || fillerTools < 0) {
  console.error("--filler-tools needs a whole number, 0 or more");
  Deno.exit(2);
}
const server = createDemoServer({ fillerTools });
await server.connect(new StdioServerTransport());
// Exit when the client goes away (stdin closed), so no process is left behind.
process.stdin.on("end", () => Deno.exit(0));
