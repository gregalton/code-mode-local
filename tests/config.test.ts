// Spec section 3.2: harness configuration. Added after implementation to cover the CONFIG_DIR placeholder.
import { assertEquals, assertThrows } from "@std/assert";
import { parseConfig } from "../src/config.ts";

const base = { upstreams: [{ name: "a", command: "deno", args: ["run", "${CONFIG_DIR}/x.ts"], env: { P: "${CONFIG_DIR}/p" } }] };

Deno.test("3.2-a CONFIG_DIR is replaced in command, args and env values", () => {
  const c = parseConfig(JSON.stringify(base), "/etc/demo");
  assertEquals(c.upstreams[0].args, ["run", "/etc/demo/x.ts"]);
  assertEquals(c.upstreams[0].env, { P: "/etc/demo/p" });
});

Deno.test("3.2-b limits default, override, and are capped at 60 seconds", () => {
  assertEquals(parseConfig(JSON.stringify(base)).limits.timeoutMs, 10_000);
  assertEquals(parseConfig(JSON.stringify({ ...base, limits: { timeoutMs: 500 } })).limits.timeoutMs, 500);
  assertEquals(parseConfig(JSON.stringify({ ...base, limits: { timeoutMs: 999_999 } })).limits.timeoutMs, 60_000);
});

Deno.test("3.2-c bad config is rejected with a readable message", () => {
  assertThrows(() => parseConfig(JSON.stringify({ ...base, extra: 1 })), Error, "unknown key");
  assertThrows(() => parseConfig(JSON.stringify({ ...base, limits: { nope: 1 } })), Error, "unknown limit");
  assertThrows(() => parseConfig(JSON.stringify({ upstreams: [base.upstreams[0], base.upstreams[0]] })), Error, "duplicate");
  assertThrows(() => parseConfig("{"), Error, "not valid JSON");
});
