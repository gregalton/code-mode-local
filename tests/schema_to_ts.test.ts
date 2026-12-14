// Spec section 4.2: JSON Schema to TypeScript declarations.
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { schemaToTsDeclaration } from "../src/schema_to_ts.ts";
import { norm } from "./support/fixtures.ts";
import { denoCheck } from "./support/tscheck.ts";

const gen = (schema: Record<string, unknown>, name: string) => norm(schemaToTsDeclaration(schema, name));

Deno.test("4.2-a object with primitives: required vs optional", () => {
  const out = gen({
    type: "object",
    properties: { id: { type: "string" }, count: { type: "integer" }, ratio: { type: "number" }, ok: { type: "boolean" }, nothing: { type: "null" } },
    required: ["id", "count"],
  }, "Sample");
  assertStringIncludes(out, "interface Sample {");
  assertStringIncludes(out, "id: string;");
  assertStringIncludes(out, "count: number;");
  assertStringIncludes(out, "ratio?: number;");
  assertStringIncludes(out, "ok?: boolean;");
  assertStringIncludes(out, "nothing?: null;");
});

Deno.test("4.2-b string enum becomes a union of literals; numeric enum too", () => {
  const out = gen({
    type: "object",
    properties: { priority: { type: "string", enum: ["low", "medium", "high"] }, level: { enum: [1, 2] } },
  }, "E");
  assertStringIncludes(out, 'priority?: "low" | "medium" | "high";');
  assertStringIncludes(out, "level?: 1 | 2;");
});

Deno.test("4.2-c arrays, nested objects and tuples", () => {
  const out = gen({
    type: "object",
    properties: {
      tags: { type: "array", items: { type: "string" } },
      people: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
      pair: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false },
    },
  }, "A");
  assertStringIncludes(out, "tags?: string[];");
  assertMatch(out, /people\?: \{ name: string;? ?\}\[\];/);
  assertStringIncludes(out, "pair?: [string, number];");
});

Deno.test("4.2-d nullable: type array with null, and anyOf with null", () => {
  const out = gen({
    type: "object",
    properties: { a: { type: ["string", "null"] }, b: { anyOf: [{ type: "number" }, { type: "null" }] } },
    required: ["a", "b"],
  }, "N");
  assertStringIncludes(out, "a: string | null;");
  assertStringIncludes(out, "b: number | null;");
});

Deno.test("4.2-e oneOf at the root is a type alias union; allOf is an intersection", () => {
  assertStringIncludes(gen({ oneOf: [{ type: "string" }, { type: "number" }] }, "Id"), "type Id = string | number;");
  const inter = gen({
    allOf: [
      { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
      { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
    ],
  }, "Both");
  assertMatch(inter, /type Both = \{ a: string;? ?\} & \{ b: number;? ?\};/);
});

Deno.test("4.2-f local $ref/$defs become named declarations prefixed with the root name", () => {
  const out = gen({
    $defs: { Tag: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
    type: "object",
    properties: { tag: { $ref: "#/$defs/Tag" }, tags: { type: "array", items: { $ref: "#/$defs/Tag" } } },
  }, "Sample");
  assertStringIncludes(out, "interface SampleTag {");
  assertStringIncludes(out, "tag?: SampleTag;");
  assertStringIncludes(out, "tags?: SampleTag[];");
});

Deno.test("4.2-g recursive $ref terminates and stays a named reference", () => {
  const out = gen({
    $defs: { Node: { type: "object", properties: { value: { type: "string" }, children: { type: "array", items: { $ref: "#/$defs/Node" } } } } },
    $ref: "#/$defs/Node",
  }, "Tree");
  assertStringIncludes(out, "children?: TreeNode[];");
  assertStringIncludes(out, "type Tree = TreeNode;");
});

Deno.test("4.2-h maps: additionalProperties as Record, or an index signature next to named properties", () => {
  assertStringIncludes(gen({ type: "object", additionalProperties: { type: "number" } }, "M"), "type M = Record<string, number>;");
  const mixed = gen({ type: "object", properties: { id: { type: "string" } }, additionalProperties: true }, "Mixed");
  assertStringIncludes(mixed, "[key: string]: unknown;");
});

Deno.test("4.2-i property names that are not identifiers are quoted", () => {
  const out = gen({ type: "object", properties: { "content-type": { type: "string" }, "1st": { type: "string" } } }, "Q");
  assertStringIncludes(out, '"content-type"?: string;');
  assertStringIncludes(out, '"1st"?: string;');
});

Deno.test("4.2-j descriptions become JSDoc and cannot break out of the comment", () => {
  const raw = schemaToTsDeclaration({
    type: "object",
    properties: { title: { type: "string", description: "Short title" }, evil: { type: "string", description: "x */ export const hacked = 1; /* y" } },
  }, "Doc");
  assertStringIncludes(norm(raw), "/** Short title */");
  const opens = (raw.match(/\/\*\*/g) ?? []).length;
  const closes = (raw.match(/\*\//g) ?? []).length;
  assertEquals(closes, opens, "every JSDoc block must close exactly once");
  assert(!/export const hacked/.test(raw.replace(/\/\*\*[\s\S]*?\*\//g, "")), "description text must stay inside the comment");
});

Deno.test("4.2-k unknown shapes degrade to unknown; const becomes a literal", () => {
  assertStringIncludes(gen({}, "Any"), "type Any = unknown;");
  assertStringIncludes(gen({ const: "fixed" }, "C"), 'type C = "fixed";');
});

Deno.test("4.2-l every declaration the generator emits type-checks with the real compiler", async () => {
  const schemas: [string, Record<string, unknown>][] = [
    ["P", { type: "object", properties: { id: { type: "string" }, n: { type: "integer" } }, required: ["id"] }],
    ["Nested", { type: "object", properties: { a: { type: "array", items: { type: "object", properties: { x: { type: "number" } } } } } }],
    ["U", { oneOf: [{ type: "string" }, { type: "object", properties: { k: { type: "boolean" } } }] }],
    ["Tree", { $defs: { Node: { type: "object", properties: { children: { type: "array", items: { $ref: "#/$defs/Node" } } } } }, $ref: "#/$defs/Node" }],
    ["Doc", { type: "object", properties: { evil: { type: "string", description: "x */ y" } } }],
    ["Q", { type: "object", properties: { "content-type": { type: "string" } } }],
    ["Tup", { type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false }],
    ["Nul", { type: "object", properties: { a: { type: ["string", "null"] } } }],
  ];
  const all = schemas.map(([name, s]) => schemaToTsDeclaration(s, name)).join("\n\n");
  assertEquals(await denoCheck(all), null);
});
