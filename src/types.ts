// Public types. These are the interfaces the spec defines (spec sections 3 to 6, 9).
// This file is part of the contract and is real; everything that does work is still a stub.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonSchema = Record<string, unknown>;

/** A tool as listed by an upstream MCP server (tools/list), tagged with the alias we gave that server. */
export interface UpstreamTool {
  server: string;
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
}

/** One callable function in the generated TypeScript API (spec section 4). */
export interface CatalogEntry {
  server: string;          // upstream alias from config, e.g. "workspace"
  tool: string;            // original MCP tool name, e.g. "list_notes"
  namespace: string;       // sanitized alias used in code, e.g. "workspace"
  fn: string;              // camelCase function name, e.g. "listNotes"
  qualifiedName: string;   // namespace + "." + fn
  description: string;
  inputTypeName: string;   // e.g. "WorkspaceListNotesInput"
  outputTypeName: string;  // e.g. "WorkspaceListNotesOutput", or "unknown" when the tool has no outputSchema
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  paramNames: string[];
  requiredParams: string[];
  signature: string;       // one line, e.g. "workspace.listNotes(input?: WorkspaceListNotesInput): Promise<WorkspaceListNotesOutput>"
  declarations: string;    // the Input/Output interface text for this entry only
}
export interface Catalog { entries: CatalogEntry[] }

export interface SearchInput { query?: string; server?: string; tool?: string; limit?: number }
export interface SearchResultItem {
  qualifiedName: string; server: string; tool: string; description: string; signature: string; score: number;
}
export interface SearchResult {
  total: number;                 // matches before the limit is applied
  returned: number;
  results: SearchResultItem[];
  declarations: string;          // TS declarations needed by the returned results, deduplicated
  servers: { name: string; toolCount: number }[];
  hint?: string;                 // present when results is empty
}

export interface Limits {
  timeoutMs: number;
  maxHeapMb: number;
  maxResultBytes: number;
  maxLogBytes: number;
  maxToolCalls: number;
  maxConcurrentToolCalls: number;
}
export const DEFAULT_LIMITS: Limits = {
  timeoutMs: 10_000,
  maxHeapMb: 128,
  maxResultBytes: 16_384,
  maxLogBytes: 4_096,
  maxToolCalls: 200,
  maxConcurrentToolCalls: 8,
};

export type ErrorKind =
  | "syntax" | "runtime" | "timeout" | "memory" | "output_limit" | "permission_denied"
  | "tool_error" | "tool_call_limit" | "serialization" | "sandbox_crash";

export interface ExecuteError {
  kind: ErrorKind;
  message: string;
  name?: string;     // JS error name, e.g. "TypeError", "ToolError"
  line?: number;     // 1-based, relative to the model's code
  column?: number;
  stack?: string;    // user frames only, no host paths
  tool?: string;     // qualifiedName, for tool_error
  hint?: string;     // a short next step for the model
}
export interface ExecuteMeta {
  logs: string[];
  logsTruncated: boolean;
  toolCalls: number;
  toolResultBytes: number; // bytes of tool results that stayed inside the sandbox
  durationMs: number;
}
export type ExecuteResult =
  | ({ ok: true; result: Json } & ExecuteMeta)
  | ({ ok: false; error: ExecuteError; preview?: string } & ExecuteMeta);

export type ToolOutcome = { ok: true; value: Json } | { ok: false; message: string };
export type ToolCaller = (call: { server: string; tool: string; args: Record<string, Json> }) => Promise<ToolOutcome>;

export interface SandboxOptions {
  catalog: Catalog;
  callTool: ToolCaller;
  limits?: Partial<Limits>;
  /** Test hook: called once, right after the sandbox process starts. */
  onSpawn?: (info: { pid: number; args: string[] }) => void;
}
