import { DEFAULT_LIMITS } from "./types.ts";
import type { CatalogEntry, ExecuteError, ExecuteResult, Json, Limits, SandboxOptions, ToolOutcome } from "./types.ts";

// Spec sections 6 and 7: run model-written TypeScript in a zero-permission Deno process with a JSON-lines tool bridge.

const RUNNER_URL = new URL("./sandbox_runner.ts", import.meta.url).href;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const KINDS = new Set([
  "syntax", "runtime", "timeout", "memory", "output_limit", "permission_denied", "tool_error", "tool_call_limit", "serialization", "sandbox_crash",
]);

const enc = new TextEncoder();
const dec = new TextDecoder();

// PATH only (never secrets). With no PATH at all, a denied subprocess attempt would fail with "not found" instead of a permission error.
function safePath(): string {
  try {
    return Deno.env.get("PATH") ?? "/usr/bin:/bin";
  } catch {
    return "/usr/bin:/bin";
  }
}

function scrub(text: string): string {
  return text.replace(/file:\/\/\S+/g, "<path>").replace(/\/(?:home|workspace|tmp|usr|root)\/\S+/g, "<path>");
}

export async function runInSandbox(code: string, options: SandboxOptions): Promise<ExecuteResult> {
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
  const nonce = crypto.randomUUID();
  const started = performance.now();
  const byTool = new Map<string, CatalogEntry>();
  for (const e of options.catalog.entries) byTool.set(e.server + "\0" + e.tool, e);

  const flags = [
    "run", "--no-prompt", "--quiet", "--no-remote", "--no-npm", "--no-config", "--no-lock",
    "--v8-flags=--max-old-space-size=" + limits.maxHeapMb,
  ];
  const args = [...flags, RUNNER_URL];
  const child = new Deno.Command("deno", { args, clearEnv: true, env: { PATH: safePath() }, stdin: "piped", stdout: "piped", stderr: "piped" }).spawn();
  options.onSpawn?.({ pid: child.pid, args });

  const logs: string[] = [];
  let logsTruncated = false;
  let toolCalls = 0;
  let toolResultBytes = 0;
  let outcome: { ok: true; result: Json } | { ok: false; error: ExecuteError; preview?: string } | undefined;
  let settle!: () => void;
  const settled = new Promise<void>((r) => (settle = r));
  const finish = (o: NonNullable<typeof outcome>) => {
    if (outcome) return;
    outcome = o;
    settle();
  };

  // Writes to the sandbox are serialized.
  const writer = child.stdin.getWriter();
  let chain: Promise<void> = Promise.resolve();
  const send = (message: Record<string, unknown>) => {
    chain = chain.then(() => writer.write(enc.encode(JSON.stringify(message) + "\n"))).catch(() => {});
  };
  send({
    t: "init", n: nonce, code, maxResultBytes: limits.maxResultBytes, maxLogBytes: limits.maxLogBytes,
    namespaces: groupByNamespace(options.catalog.entries),
  });

  // Concurrency limit for upstream calls.
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  const acquire = () => inFlight < limits.maxConcurrentToolCalls ? (inFlight++, Promise.resolve()) : new Promise<void>((r) => waiting.push(() => { inFlight++; r(); }));
  const release = () => { inFlight--; waiting.shift()?.(); };

  async function dispatch(m: Record<string, unknown>) {
    const id = m.id;
    const reply = (ok: boolean, payload: Record<string, unknown>) => {
      if (!outcome) send({ t: "result", id, ok, ...payload });
    };
    const entry = typeof m.server === "string" && typeof m.tool === "string" ? byTool.get(m.server + "\0" + m.tool) : undefined;
    if (typeof id !== "number" || !entry) {
      reply(false, { message: "Unknown function. Use search to see what exists." });
      return;
    }
    toolCalls++;
    if (toolCalls > limits.maxToolCalls) {
      finish({
        ok: false,
        error: {
          kind: "tool_call_limit", message: "The code made more than " + limits.maxToolCalls + " tool calls and was stopped.",
          hint: "Fetch less data per call, or split the work into several execute calls.",
        },
      });
      return;
    }
    const input = m.args;
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      reply(false, { message: entry.qualifiedName + ": input must be an object" });
      return;
    }
    for (const key of entry.requiredParams) {
      if ((input as Record<string, unknown>)[key] === undefined) {
        reply(false, { message: entry.qualifiedName + ": missing required field \"" + key + "\"" });
        return;
      }
    }
    await acquire();
    let result: ToolOutcome;
    try {
      result = await options.callTool({ server: entry.server, tool: entry.tool, args: input as Record<string, Json> });
    } catch (e) {
      result = { ok: false, message: "upstream failed: " + (e instanceof Error ? e.message : String(e)) };
    } finally {
      release();
    }
    if (result.ok) {
      const text = JSON.stringify(result.value) ?? "null";
      toolResultBytes += enc.encode(text).length;
      reply(true, { value: result.value });
    } else {
      reply(false, { message: result.message });
    }
  }

  function handleLine(line: string) {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line);
    } catch {
      return; // not ours (garbage or forged); ignore
    }
    if (typeof m !== "object" || m === null || m.n !== nonce) return;
    switch (m.t) {
      case "call": void dispatch(m); break;
      case "log": if (typeof m.line === "string" && !outcome) logs.push(m.line); break;
      case "log_truncated": logsTruncated = true; break;
      case "done": {
        if (typeof m.result !== "string") return;
        const size = enc.encode(m.result).length;
        if (size > limits.maxResultBytes) {
          finish({ ok: false, preview: m.result.slice(0, 200), error: {
            kind: "output_limit", message: "The result is " + size + " bytes, over the limit of " + limits.maxResultBytes + " bytes.",
            hint: "Filter, slice or summarize the data in your code and return only what you need.",
          } });
          return;
        }
        try {
          finish({ ok: true, result: JSON.parse(m.result) as Json });
        } catch {
          finish({ ok: false, error: { kind: "sandbox_crash", message: "The sandbox returned a result that is not valid JSON." } });
        }
        break;
      }
      case "fail": {
        const e = (m.error ?? {}) as Record<string, unknown>;
        const kind = typeof e.kind === "string" && KINDS.has(e.kind) ? e.kind : "runtime";
        const error: ExecuteError = { kind: kind as ExecuteError["kind"], message: scrub(String(e.message ?? "The code failed.")) };
        if (typeof e.name === "string") error.name = e.name;
        if (typeof e.line === "number") error.line = e.line;
        if (typeof e.column === "number") error.column = e.column;
        if (typeof e.stack === "string") error.stack = scrub(e.stack);
        if (typeof e.tool === "string") error.tool = e.tool;
        if (typeof e.hint === "string") error.hint = e.hint;
        finish({ ok: false, error, preview: typeof m.preview === "string" ? m.preview.slice(0, 200) : undefined });
        break;
      }
    }
  }

  // Read protocol lines, with a cap on how much one line may hold.
  const readStdout = (async () => {
    let buffer = "";
    try {
      for await (const chunk of child.stdout) {
        buffer += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
        }
        if (buffer.length > MAX_LINE_BYTES) {
          finish({ ok: false, error: { kind: "output_limit", message: "The sandbox produced more output than allowed." } });
          return;
        }
      }
    } catch { /* process was killed */ }
  })();
  let stderrText = "";
  const readStderr = (async () => {
    try {
      for await (const chunk of child.stderr) if (stderrText.length < 20000) stderrText += dec.decode(chunk, { stream: true });
    } catch { /* ignore */ }
  })();

  const timer = setTimeout(() => {
    finish({
      ok: false,
      error: {
        kind: "timeout", message: "The code ran longer than the " + limits.timeoutMs + " ms limit and was stopped.",
        hint: "Do less work per call: fetch less data, run calls in parallel with Promise.all, or split the task.",
      },
    });
  }, limits.timeoutMs);

  const exited = child.status.then((s) => s);
  const early = await Promise.race([settled, exited.then(() => "exit" as const)]);
  if (early === "exit" && !outcome) {
    // The process ended on its own; let pending stdout lines be handled first.
    await Promise.race([readStdout, new Promise((r) => setTimeout(r, 1000))]);
  }
  clearTimeout(timer);
  const status = await killAndWait(child, exited);
  await Promise.race([readStdout, new Promise((r) => setTimeout(r, 500))]);
  await Promise.race([readStderr, new Promise((r) => setTimeout(r, 200))]);
  try { writer.releaseLock(); } catch { /* ignore */ }

  if (!outcome) {
    const oom = status.code === 133 || status.signal === "SIGTRAP" || /heap|out of memory|Last few GCs/i.test(stderrText);
    outcome = oom
      ? { ok: false, error: { kind: "memory", message: "The code used more than " + limits.maxHeapMb + " MB of memory and was stopped.", hint: "Process data in smaller pieces and return only what you need." } }
      : { ok: false, error: { kind: "sandbox_crash", message: "The sandbox stopped unexpectedly (exit code " + status.code + "). " + scrub(stderrText.trim().split("\n").slice(-2).join(" ")).slice(0, 300) } };
  }
  const meta = { logs, logsTruncated, toolCalls, toolResultBytes, durationMs: Math.round(performance.now() - started) };
  return outcome.ok ? { ok: true, result: outcome.result, ...meta } : { ok: false, error: outcome.error, preview: outcome.preview, ...meta };
}

async function killAndWait(child: Deno.ChildProcess, exited: Promise<Deno.CommandStatus>): Promise<Deno.CommandStatus> {
  try { child.kill("SIGKILL"); } catch { /* already gone */ }
  return await exited;
}

function groupByNamespace(entries: CatalogEntry[]) {
  const map = new Map<string, { fn: string; server: string; tool: string }[]>();
  for (const e of entries) map.set(e.namespace, [...(map.get(e.namespace) ?? []), { fn: e.fn, server: e.server, tool: e.tool }]);
  return [...map].map(([ns, fns]) => ({ ns, fns }));
}
