import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const ROOT = new URL("../../", import.meta.url).pathname;

export interface UpstreamConfig { name: string; command: string; args: string[]; env?: Record<string, string> }

// NOTE for the implementation step: these flags are the starting point. Minimize them (principle of least
// privilege) and keep deno.json tasks in sync. The sandbox's own flags are specified separately (spec section 7).
export function demoUpstream(name = "workspace", extraArgs: string[] = []): UpstreamConfig {
  return {
    name, command: "deno",
    args: ["run", "--no-prompt", "--allow-env", "--allow-read", ROOT + "src/demo_server/main.ts", ...extraArgs],
  };
}

export async function writeConfig(upstreams: UpstreamConfig[], limits: Record<string, number> = {}): Promise<string> {
  const path = await Deno.makeTempFile({ prefix: "code-mode-config-", suffix: ".json" });
  await Deno.writeTextFile(path, JSON.stringify({ upstreams, limits }, null, 2));
  return path;
}

export interface Connected { client: Client; close(): Promise<void> }

/** Connect to a stdio MCP server. If the process dies on startup, the error includes its stderr so the real reason shows. */
export async function connect(command: string, args: string[]): Promise<Connected> {
  const transport = new StdioClientTransport({ command, args, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (d: Uint8Array) => { stderr += new TextDecoder().decode(d); });
  const client = new Client({ name: "spec-tests", version: "0.0.0" });
  try {
    await client.connect(transport);
  } catch (e) {
    await new Promise((r) => setTimeout(r, 200));
    throw new Error("server failed to start: " + (e as Error).message + "\n--- server stderr ---\n" + stderr.slice(0, 2000));
  }
  return { client, close: () => client.close() };
}

export async function startHarness(upstreams: UpstreamConfig[], limits: Record<string, number> = {}): Promise<Connected> {
  const config = await writeConfig(upstreams, limits);
  return connect("deno", ["run", "--no-prompt", "--allow-env", "--allow-read", "--allow-run=deno", ROOT + "src/main.ts", "--config", config]);
}

export function startDemoServer(extraArgs: string[] = []): Promise<Connected> {
  const u = demoUpstream("workspace", extraArgs);
  return connect(u.command, u.args);
}

export interface ToolResult { content?: { type: string; text?: string }[]; isError?: boolean }
export async function call(c: Connected, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await c.client.callTool({ name, arguments: args })) as ToolResult;
}
export const textOf = (r: ToolResult): string => (r.content ?? []).map((p) => p.text ?? "").join("");
// deno-lint-ignore no-explicit-any
export const jsonOf = (r: ToolResult): any => JSON.parse(textOf(r));

export interface ToolDef {
  name: string; description?: string;
  inputSchema: { type?: string; properties?: Record<string, unknown>; required?: string[] };
  outputSchema?: Record<string, unknown>;
}
export async function listTools(c: Connected): Promise<ToolDef[]> {
  return (await c.client.listTools()).tools as unknown as ToolDef[];
}
