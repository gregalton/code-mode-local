import { pascalCase, schemaToTsDeclaration } from "./schema_to_ts.ts";
import type { Catalog, CatalogEntry, UpstreamTool } from "./types.ts";

// Spec section 4.1 and 4.3: naming, collisions, signatures. Spec 4.4: declaration text.

const RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export",
  "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return", "super",
  "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield", "let", "static", "await",
  "async", "implements", "interface", "package", "private", "protected", "public", "arguments", "eval", "undefined",
  // Names the sandbox already uses; a server alias must not shadow them.
  "console", "Deno", "globalThis", "JSON", "Promise", "Object", "Array", "Math", "Date", "Map", "Set", "Error",
  "ToolError", "fetch", "self", "window",
]);

export function namespaceFor(alias: string): string {
  let ns = alias.replace(/[^A-Za-z0-9_]+/g, "_");
  if (ns === "" || ns === "_") ns = "_";
  if (/^[0-9]/.test(ns)) ns = "_" + ns;
  if (RESERVED.has(ns)) ns += "_";
  return ns;
}

export function functionNameFor(tool: string): string {
  const words = tool.split(/[_\-\s.]+/).filter(Boolean);
  if (words.length === 0) return "tool";
  const name = words.map((w, i) => (i === 0 ? w[0].toLowerCase() + w.slice(1) : w[0].toUpperCase() + w.slice(1))).join("");
  const safe = name.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[0-9]/.test(safe) ? "_" + safe : safe;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function buildCatalog(tools: UpstreamTool[]): Catalog {
  // Group by namespace so collisions are resolved per namespace, independent of input order.
  const aliasOf = new Map<string, string>(); // namespace -> server alias
  const byNs = new Map<string, UpstreamTool[]>();
  for (const t of tools) {
    const ns = namespaceFor(t.server);
    const seen = aliasOf.get(ns);
    if (seen !== undefined && seen !== t.server) {
      throw new Error("server aliases \"" + seen + "\" and \"" + t.server + "\" both become the namespace \"" + ns + "\"; rename one");
    }
    aliasOf.set(ns, t.server);
    byNs.set(ns, [...(byNs.get(ns) ?? []), t]);
  }
  const entries: CatalogEntry[] = [];
  for (const [ns, list] of byNs) {
    const sorted = [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const used = new Map<string, number>();
    for (const t of sorted) {
      const base = functionNameFor(t.name);
      const n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      const fn = n === 1 ? base : base + "_" + n;
      const prefix = pascalCase(ns) + pascalCase(fn);
      const inputTypeName = prefix + "Input";
      const outputTypeName = t.outputSchema ? prefix + "Output" : "unknown";
      const required = Array.isArray(t.inputSchema.required) ? (t.inputSchema.required as string[]) : [];
      const props = t.inputSchema.properties && typeof t.inputSchema.properties === "object"
        ? Object.keys(t.inputSchema.properties as object)
        : [];
      const declarations = [
        schemaToTsDeclaration(t.inputSchema, inputTypeName),
        ...(t.outputSchema ? [schemaToTsDeclaration(t.outputSchema, outputTypeName)] : []),
      ].join("\n\n");
      entries.push({
        server: t.server, tool: t.name, namespace: ns, fn, qualifiedName: ns + "." + fn,
        description: oneLine(t.description ?? ""), inputTypeName, outputTypeName,
        inputSchema: t.inputSchema, outputSchema: t.outputSchema, paramNames: props, requiredParams: required,
        signature: ns + "." + fn + "(input" + (required.length ? "" : "?") + ": " + inputTypeName + "): Promise<" + outputTypeName + ">",
        declarations,
      });
    }
  }
  entries.sort((a, b) => (a.qualifiedName < b.qualifiedName ? -1 : a.qualifiedName > b.qualifiedName ? 1 : 0));
  return { entries };
}

/** A self-contained .ts declaration text for the given entries (valid under 'deno check'). */
export function renderDeclarations(entries: CatalogEntry[]): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (!seen.has(e.declarations)) {
      seen.add(e.declarations);
      parts.push(e.declarations);
    }
  }
  const byNs = new Map<string, CatalogEntry[]>();
  for (const e of entries) byNs.set(e.namespace, [...(byNs.get(e.namespace) ?? []), e]);
  for (const [ns, list] of byNs) {
    const lines = list.map((e) => {
      const doc = e.description ? "  /** " + e.description.replace(/\*\//g, "*\\/") + " */\n" : "";
      const required = e.requiredParams.length > 0;
      return doc + "  " + e.fn + "(input" + (required ? "" : "?") + ": " + e.inputTypeName + "): Promise<" + e.outputTypeName + ">;";
    });
    parts.push("declare const " + ns + ": {\n" + lines.join("\n") + "\n};");
  }
  return parts.join("\n\n");
}
