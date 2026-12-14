import type { JsonSchema } from "./types.ts";

// Spec section 4.2: JSON Schema to TypeScript declaration text. Pure; does no I/O.

type Schema = Record<string, unknown> | boolean;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function pascalCase(text: string): string {
  const parts = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const joined = parts.map((p) => p[0].toUpperCase() + p.slice(1)).join("");
  return /^[0-9]/.test(joined) ? "T" + joined : joined;
}

function docComment(description: unknown, indent: string): string {
  if (typeof description !== "string" || !description.trim()) return "";
  const text = description.replace(/\s+/g, " ").trim().replace(/\*\//g, "*\\/");
  return indent + "/** " + text + " */\n";
}

interface Ctx {
  rootName: string;
  defs: Record<string, Schema>;
  defNames: Map<string, string>; // "#/$defs/X" -> declared type name
}

function refName(ref: string, ctx: Ctx): string {
  if (ref === "#") return ctx.rootName;
  return ctx.defNames.get(ref) ?? "unknown";
}

const paren = (t: string) => (/[|&]/.test(t) && !/^[\[{(]/.test(t) ? "(" + t + ")" : /\|/.test(t) ? "(" + t + ")" : t);

function literal(v: unknown): string {
  const s = JSON.stringify(v);
  return s === undefined ? "unknown" : s;
}

function memberName(name: string): string {
  return IDENT.test(name) ? name : JSON.stringify(name);
}

function objectMembers(s: Record<string, unknown>, ctx: Ctx, multiline: boolean): string[] {
  const props = (s.properties && typeof s.properties === "object" ? s.properties : {}) as Record<string, Schema>;
  const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
  const members: string[] = [];
  for (const [name, sub] of Object.entries(props)) {
    const optional = required.has(name) ? "" : "?";
    const doc = multiline && typeof sub === "object" ? docComment((sub as Record<string, unknown>).description, "  ") : "";
    members.push(doc + (multiline ? "  " : "") + memberName(name) + optional + ": " + tsType(sub, ctx) + (multiline ? ";" : ""));
  }
  const ap = s.additionalProperties;
  if (Object.keys(props).length > 0 && ap !== false && ap !== undefined) {
    members.push((multiline ? "  " : "") + "[key: string]: unknown" + (multiline ? ";" : ""));
  }
  return members;
}

function isMapOnly(s: Record<string, unknown>): boolean {
  const props = s.properties;
  const hasProps = props && typeof props === "object" && Object.keys(props).length > 0;
  return !hasProps && s.additionalProperties !== undefined && s.additionalProperties !== false;
}

function objectType(s: Record<string, unknown>, ctx: Ctx): string {
  if (isMapOnly(s)) {
    const ap = s.additionalProperties;
    return "Record<string, " + (ap === true ? "unknown" : tsType(ap as Schema, ctx)) + ">";
  }
  const members = objectMembers(s, ctx, false);
  return members.length === 0 ? "{}" : "{ " + members.join("; ") + " }";
}

function tsType(schema: Schema | undefined, ctx: Ctx): string {
  if (schema === true || schema === undefined) return "unknown";
  if (schema === false) return "never";
  const s = schema;
  if (typeof s.$ref === "string") return refName(s.$ref, ctx);
  if ("const" in s) return literal(s.const);
  if (Array.isArray(s.enum)) return s.enum.length ? s.enum.map(literal).join(" | ") : "never";
  if (Array.isArray(s.allOf) && s.allOf.length) return s.allOf.map((x) => paren(tsType(x as Schema, ctx))).join(" & ");
  for (const key of ["oneOf", "anyOf"] as const) {
    const list = s[key];
    if (Array.isArray(list) && list.length) return unique(list.map((x) => tsType(x as Schema, ctx))).join(" | ");
  }
  const t = s.type;
  if (Array.isArray(t)) return unique(t.map((one) => tsType({ ...s, type: one }, ctx))).join(" | ");
  switch (t) {
    case "string": return "string";
    case "number":
    case "integer": return "number";
    case "boolean": return "boolean";
    case "null": return "null";
    case "array": {
      if (Array.isArray(s.prefixItems)) return "[" + s.prefixItems.map((x) => tsType(x as Schema, ctx)).join(", ") + "]";
      return s.items === undefined ? "unknown[]" : paren(tsType(s.items as Schema, ctx)) + "[]";
    }
    case "object": return objectType(s, ctx);
  }
  if (s.properties && typeof s.properties === "object") return objectType(s, ctx);
  if (s.additionalProperties !== undefined && s.additionalProperties !== false && s.additionalProperties !== true) return objectType(s, ctx);
  return "unknown";
}

const unique = (xs: string[]) => [...new Set(xs)];

function declare(name: string, schema: Schema, ctx: Ctx): string {
  const doc = typeof schema === "object" ? docComment(schema.description, "") : "";
  if (typeof schema === "object" && typeof schema.$ref !== "string" && !("enum" in schema) && !("const" in schema) &&
      !Array.isArray(schema.allOf) && !Array.isArray(schema.oneOf) && !Array.isArray(schema.anyOf) && !Array.isArray(schema.type) &&
      (schema.type === "object" || (schema.type === undefined && schema.properties)) && !isMapOnly(schema)) {
    const members = objectMembers(schema, ctx, true);
    return doc + "interface " + name + " {\n" + members.join("\n") + (members.length ? "\n" : "") + "}";
  }
  return doc + "type " + name + " = " + tsType(schema, ctx) + ";";
}

/** Returns TypeScript declaration text for one JSON Schema, named typeName. */
export function schemaToTsDeclaration(schema: JsonSchema, typeName: string): string {
  const defsRaw = { ...((schema.definitions as Record<string, Schema>) ?? {}), ...((schema.$defs as Record<string, Schema>) ?? {}) };
  const ctx: Ctx = { rootName: typeName, defs: defsRaw, defNames: new Map() };
  for (const key of Object.keys((schema.$defs as object) ?? {})) ctx.defNames.set("#/$defs/" + key, typeName + pascalCase(key));
  for (const key of Object.keys((schema.definitions as object) ?? {})) ctx.defNames.set("#/definitions/" + key, typeName + pascalCase(key));
  const out = [declare(typeName, schema as Schema, ctx)];
  const seen = new Set<string>();
  for (const [ref, name] of ctx.defNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    const key = ref.split("/").pop()!;
    out.push(declare(name, defsRaw[key], ctx));
  }
  return out.join("\n\n");
}
