import { assert } from "@std/assert";
import { buildCatalog } from "../../src/catalog.ts";
import { runInSandbox } from "../../src/sandbox.ts";
import type { ExecuteResult, Json, Limits, ToolCaller } from "../../src/types.ts";
import { fixtureTools } from "./fixtures.ts";

export interface Recorder { calls: { server: string; tool: string; args: Record<string, Json> }[]; maxInFlight: number }

/** A fake upstream: records calls, answers from a handler. */
export function fakeUpstream(
  handler: (tool: string, args: Record<string, Json>) => Promise<Json> | Json = () => ({ ok: true }),
  delayMs = 0,
): { callTool: ToolCaller; rec: Recorder } {
  const rec: Recorder = { calls: [], maxInFlight: 0 };
  let inFlight = 0;
  const callTool: ToolCaller = async (c) => {
    rec.calls.push(c);
    inFlight++;
    rec.maxInFlight = Math.max(rec.maxInFlight, inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { ok: true, value: await handler(c.tool, c.args) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    } finally {
      inFlight--;
    }
  };
  return { callTool, rec };
}

export function run(code: string, opts: { limits?: Partial<Limits>; callTool?: ToolCaller; onSpawn?: (i: { pid: number; args: string[] }) => void } = {}): Promise<ExecuteResult> {
  return runInSandbox(code, {
    catalog: buildCatalog(fixtureTools),
    callTool: opts.callTool ?? fakeUpstream().callTool,
    limits: opts.limits,
    onSpawn: opts.onSpawn,
  });
}

export function assertOk(r: ExecuteResult): Extract<ExecuteResult, { ok: true }> {
  assert(r.ok, "expected ok:true but got " + JSON.stringify(r));
  return r;
}
export function assertFail(r: ExecuteResult, kind: string): Extract<ExecuteResult, { ok: false }> {
  assert(!r.ok, "expected ok:false (" + kind + ") but got " + JSON.stringify(r).slice(0, 300));
  assert(r.error.kind === kind, "expected kind " + kind + " but got " + JSON.stringify(r.error));
  return r;
}
