import type { Catalog, CatalogEntry, SearchInput, SearchResult, SearchResultItem } from "./types.ts";

// Spec section 5: deterministic ranking and filtering. Never calls an upstream and never runs code.

export function tokenize(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
}

const byQualifiedName = (a: { qualifiedName: string }, b: { qualifiedName: string }) =>
  a.qualifiedName < b.qualifiedName ? -1 : a.qualifiedName > b.qualifiedName ? 1 : 0;

function score(entry: CatalogEntry, queryTokens: string[]): number {
  const nameTokens = tokenize(entry.fn);
  const paramTokens = new Set(entry.paramNames.flatMap(tokenize));
  const descTokens = new Set(tokenize(entry.description));
  let total = 0;
  for (const q of queryTokens) {
    if (nameTokens.includes(q)) total += 3;
    else if (nameTokens.some((n) => n.startsWith(q))) total += 1.5;
    if (paramTokens.has(q)) total += 1.5;
    if (descTokens.has(q)) total += 1;
  }
  if (total > 0) {
    const a = new Set(queryTokens), b = new Set(nameTokens);
    if (a.size === b.size && [...a].every((x) => b.has(x))) total += 5;
  }
  return total;
}

const toItem = (e: CatalogEntry, s: number): SearchResultItem => ({
  qualifiedName: e.qualifiedName, server: e.server, tool: e.tool, description: e.description, signature: e.signature, score: s,
});

export function searchCatalog(catalog: Catalog, input: SearchInput): SearchResult {
  const limit = Math.min(20, Math.max(1, Math.floor(Number.isFinite(input.limit) ? (input.limit as number) : 5)));
  const nsCounts = new Map<string, number>();
  for (const e of catalog.entries) nsCounts.set(e.namespace, (nsCounts.get(e.namespace) ?? 0) + 1);
  const servers = [...nsCounts].map(([name, toolCount]) => ({ name, toolCount }));

  let pool = catalog.entries;
  if (input.server) pool = pool.filter((e) => e.server === input.server || e.namespace === input.server);

  let ranked: { entry: CatalogEntry; score: number }[];
  if (input.tool) {
    const wanted = input.tool;
    ranked = pool.filter((e) => e.qualifiedName === wanted || e.fn === wanted || e.tool === wanted).map((entry) => ({ entry, score: 0 }));
  } else if (input.query && tokenize(input.query).length > 0) {
    const qt = [...new Set(tokenize(input.query))];
    ranked = pool.map((entry) => ({ entry, score: score(entry, qt) })).filter((r) => r.score > 0);
    ranked.sort((a, b) => b.score - a.score || byQualifiedName(a.entry, b.entry));
  } else {
    ranked = pool.map((entry) => ({ entry, score: 0 }));
    ranked.sort((a, b) => byQualifiedName(a.entry, b.entry));
  }

  const shown = ranked.slice(0, limit);
  const result: SearchResult = {
    total: ranked.length,
    returned: shown.length,
    results: shown.map((r) => toItem(r.entry, r.score)),
    declarations: renderTypes(shown.map((r) => r.entry)),
    servers,
  };
  if (shown.length === 0) {
    result.hint = "No tools matched. Servers available: " + (servers.map((s) => s.name).join(", ") || "none") +
      ". Try different or fewer keywords, or call search with no arguments to list tools.";
  }
  return result;
}

/** Type declarations only (no namespace object), deduplicated; the signatures are in each result. */
function renderTypes(entries: CatalogEntry[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const e of entries) {
    if (e.declarations && !seen.has(e.declarations)) {
      seen.add(e.declarations);
      parts.push(e.declarations);
    }
  }
  return parts.join("\n\n");
}
