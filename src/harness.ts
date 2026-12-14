import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { searchCatalog } from "./search.ts";
import { runInSandbox } from "./sandbox.ts";
import type { Catalog, Limits, SearchInput, ToolCaller } from "./types.ts";

// Spec section 3: the harness MCP surface. Exactly two tools, whatever the upstreams are.

export const SEARCH_TOOL = {
  name: "search",
  description: "Find functions you can call from execute. With no arguments it lists the servers and tools available. " +
    "Give keywords in query, a server name, or an exact tool name. Results include TypeScript signatures and types.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Keywords, for example: list notes by tag" },
      server: { type: "string", description: "Only this server" },
      tool: { type: "string", description: "Exact function name, for example notes.getNote, to get its full types" },
      limit: { type: "integer", description: "Maximum results, default 5, at most 20" },
    },
  },
};

export const EXECUTE_TOOL = {
  name: "execute",
  description: "Run TypeScript in a locked sandbox with no network or file access. Write an async arrow function that calls the functions " +
    "found with search as namespace.function(input), loops, filters and combines data in code, and returns only what you need. " +
    "Errors come back as JSON with a line number.",
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", description: "An async arrow function, for example async () => { ... }" } },
    required: ["code"],
  },
};

export const harnessToolDefinitions = () => [SEARCH_TOOL, EXECUTE_TOOL];

export interface HarnessDeps { catalog: Catalog; callTool: ToolCaller; limits?: Partial<Limits> }
export interface HarnessResult { isError?: boolean; content: { type: "text"; text: string }[] }

const asText = (value: unknown, isError = false): HarnessResult => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: "text", text: JSON.stringify(value) }],
});

export function handleSearch(deps: HarnessDeps, args: Record<string, unknown>): HarnessResult {
  const input: SearchInput = {};
  if (typeof args.query === "string") input.query = args.query;
  if (typeof args.server === "string") input.server = args.server;
  if (typeof args.tool === "string") input.tool = args.tool;
  if (typeof args.limit === "number") input.limit = args.limit;
  return asText(searchCatalog(deps.catalog, input));
}

export async function handleExecute(deps: HarnessDeps, args: Record<string, unknown>): Promise<HarnessResult> {
  if (typeof args.code !== "string" || args.code.trim() === "") {
    return asText({
      ok: false, error: { kind: "syntax", message: "execute needs a non-empty \"code\" string.", hint: "Pass an async arrow function." },
      logs: [], logsTruncated: false, toolCalls: 0, toolResultBytes: 0, durationMs: 0,
    }, true);
  }
  const result = await runInSandbox(args.code, { catalog: deps.catalog, callTool: deps.callTool, limits: deps.limits });
  return asText(result, !result.ok);
}

export function createHarnessServer(deps: HarnessDeps): Server {
  const server = new Server({ name: "code-mode-local", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: harnessToolDefinitions() }));
  server.setRequestHandler(CallToolRequestSchema, async (req: { params: { name: string; arguments?: Record<string, unknown> } }) => {
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    if (req.params.name === "search") return handleSearch(deps, args);
    if (req.params.name === "execute") return await handleExecute(deps, args);
    return { isError: true, content: [{ type: "text" as const, text: "Unknown tool " + req.params.name }] };
  });
  return server;
}
