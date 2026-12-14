import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { UpstreamConfig } from "./config.ts";
import type { Json, ToolCaller, ToolOutcome, UpstreamTool } from "./types.ts";

// Spec section 3: the harness is an MCP client of each configured upstream server (stdio only).

export interface RawResult { isError: boolean; text: string; structured?: Json }
export interface Upstreams {
  tools: UpstreamTool[];
  /** The tool objects exactly as the servers listed them (used by the measurement). */
  rawTools: unknown[];
  callTool: ToolCaller;
  rawCall(server: string, tool: string, args: Record<string, unknown>): Promise<RawResult>;
  close(): Promise<void>;
}

const CONNECT_TIMEOUT_MS = 20_000;

export async function connectUpstreams(configs: UpstreamConfig[]): Promise<Upstreams> {
  const clients = new Map<string, Client>();
  const tools: UpstreamTool[] = [];
  const rawTools: unknown[] = [];
  const closeAll = async () => {
    await Promise.all([...clients.values()].map((c) => c.close().catch(() => {})));
  };
  try {
    for (const cfg of configs) {
      // Only the variables listed in config are added; the SDK passes a small safe default set (PATH, HOME, ...), not the full environment.
      const transport = new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: cfg.env ?? {}, stderr: "inherit" });
      const client = new Client({ name: "code-mode-local", version: "1.0.0" });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          client.connect(transport),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out after " + CONNECT_TIMEOUT_MS + " ms")), CONNECT_TIMEOUT_MS); }),
        ]);
        clients.set(cfg.name, client);
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? { cursor } : undefined);
          for (const t of page.tools) {
            rawTools.push(t);
            tools.push({
              server: cfg.name, name: t.name, description: t.description,
              inputSchema: t.inputSchema as Record<string, unknown>, outputSchema: t.outputSchema as Record<string, unknown> | undefined,
            });
          }
          cursor = page.nextCursor;
        } while (cursor);
      } catch (e) {
        await client.close().catch(() => {});
        throw new Error("upstream \"" + cfg.name + "\" failed to start or list its tools: " + (e instanceof Error ? e.message : String(e)));
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    await closeAll();
    throw e;
  }

  const rawCall: Upstreams["rawCall"] = async (server, tool, args) => {
    const client = clients.get(server);
    if (!client) throw new Error("unknown upstream \"" + server + "\"");
    const r = await client.callTool({ name: tool, arguments: args }) as {
      isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: Json;
    };
    const text = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    return { isError: r.isError === true, text, structured: r.structuredContent };
  };

  const callTool: ToolCaller = async ({ server, tool, args }): Promise<ToolOutcome> => {
    try {
      const r = await rawCall(server, tool, args);
      if (r.isError) return { ok: false, message: r.text || "the tool reported an error" };
      if (r.structured !== undefined) return { ok: true, value: r.structured };
      try {
        return { ok: true, value: JSON.parse(r.text) as Json };
      } catch {
        return { ok: true, value: r.text };
      }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  };

  return { tools, rawTools, callTool, rawCall, close: closeAll };
}
