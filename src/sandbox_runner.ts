// The program that runs inside the sandbox process (spec sections 6 and 7).
// It is started with NO permissions. It has no imports so it cannot depend on anything else on disk.
// Protocol: JSON lines on stdin and stdout. Every message carries the per-run nonce; the harness ignores lines without it.

const enc = new TextEncoder();
const dec = new TextDecoder();

// Capture the protocol channel before any model code runs.
const out = Deno.stdout;
const reader = Deno.stdin.readable.getReader();
let inBuffer = "";
async function readLine(): Promise<string | null> {
  for (;;) {
    const i = inBuffer.indexOf("\n");
    if (i >= 0) {
      const line = inBuffer.slice(0, i);
      inBuffer = inBuffer.slice(i + 1);
      return line;
    }
    const { value, done } = await reader.read();
    if (done) return null;
    inBuffer += dec.decode(value, { stream: true });
  }
}

interface Init {
  n: string; code: string; maxResultBytes: number; maxLogBytes: number;
  namespaces: { ns: string; fns: { fn: string; server: string; tool: string }[] }[];
}
const init = JSON.parse((await readLine()) ?? "null") as Init;
const NONCE = init.n;

function send(message: Record<string, unknown>) {
  const bytes = enc.encode(JSON.stringify({ ...message, n: NONCE }) + "\n");
  let offset = 0;
  while (offset < bytes.length) offset += out.writeSync(bytes.subarray(offset));
}

class ToolError extends Error {
  tool: string;
  constructor(tool: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.tool = tool;
  }
}
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; qname: string }>();
let seq = 0;

function callTool(qname: string, server: string, tool: string, input: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let args: unknown;
    try {
      if (input === undefined) input = {};
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("input must be an object");
      args = JSON.parse(JSON.stringify(input));
    } catch (e) {
      reject(new ToolError(qname, qname + ": " + (e as Error).message));
      return;
    }
    const id = ++seq;
    pending.set(id, { resolve, reject, qname });
    send({ t: "call", id, server, tool, args });
  });
}

// Replies from the harness.
(async () => {
  for (;;) {
    const line = await readLine();
    if (line === null) return;
    try {
      const m = JSON.parse(line);
      const p = pending.get(m.id);
      if (m.t !== "result" || !p) continue;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new ToolError(p.qname, String(m.message)));
    } catch { /* ignore garbage */ }
  }
})();

// Namespaces: one global object per upstream server.
for (const { ns, fns } of init.namespaces) {
  const api: Record<string, unknown> = {};
  for (const f of fns) api[f.fn] = (input?: unknown) => callTool(ns + "." + f.fn, f.server, f.tool, input);
  Object.defineProperty(globalThis, ns, { value: api, configurable: true, writable: true, enumerable: false });
}
Object.defineProperty(globalThis, "ToolError", { value: ToolError, configurable: true, writable: true, enumerable: false });

// Console capture, with a byte cap.
let logBytes = 0, logCount = 0, logTruncated = false;
function format(args: unknown[]): string {
  return args.map((a) => (typeof a === "string" ? a : Deno.inspect(a, { colors: false, depth: 3, compact: true, breakLength: Infinity }))).join(" ");
}
function addLog(prefix: string, args: unknown[]) {
  if (logTruncated) return;
  const line = prefix + format(args);
  const size = enc.encode(line).length + (logCount > 0 ? 1 : 0);
  if (logBytes + size > init.maxLogBytes) {
    logTruncated = true;
    send({ t: "log_truncated" });
    return;
  }
  logBytes += size;
  logCount++;
  send({ t: "log", line });
}
const prefixes: Record<string, string> = { warn: "[warn] ", error: "[error] ", trace: "[trace] ", debug: "" };
for (const key of Object.keys(console)) {
  if (typeof (console as unknown as Record<string, unknown>)[key] === "function") {
    (console as unknown as Record<string, unknown>)[key] = (...a: unknown[]) => addLog(prefixes[key] ?? "", a);
  }
}

// Error reporting.
interface Err {
  kind: string; message: string; name?: string; line?: number; column?: number; stack?: string; tool?: string; hint?: string;
}
const MODULE_FRAME = /data:text\/typescript;base64,[^\s)]*?:(\d+):(\d+)/;
const CAPABILITY: Record<string, string> = {
  net: "network", read: "filesystem", write: "filesystem", env: "environment", run: "subprocess", ffi: "native code",
  sys: "system information", import: "remote imports",
};

function userStack(e: unknown): { stack?: string; line?: number; column?: number } {
  const stack = typeof (e as Error)?.stack === "string" ? (e as Error).stack! : "";
  const frames: string[] = [];
  let line: number | undefined, column: number | undefined;
  for (const raw of stack.split("\n")) {
    const m = raw.match(MODULE_FRAME);
    if (!m) continue;
    if (line === undefined) { line = Number(m[1]); column = Number(m[2]); }
    frames.push("    at your code, line " + m[1] + ", column " + m[2]);
  }
  return { stack: frames.length ? frames.slice(0, 5).join("\n") : undefined, line, column };
}

function classify(e: unknown): Err {
  const name = typeof (e as Error)?.name === "string" ? (e as Error).name : undefined;
  const message = e instanceof Error ? e.message : String(e);
  if (name === "ToolError") {
    return { kind: "tool_error", name, message, tool: (e as ToolError).tool, hint: "Check the input against the function's type from search, or catch the error and handle it." };
  }
  const cap = message.match(/Requires (\w+) access/);
  if (name === "NotCapable" || name === "PermissionDenied" || cap || /run again with the --allow-/.test(message)) {
    const what = cap ? (CAPABILITY[cap[1]] ?? "a restricted capability") : "a restricted capability";
    return {
      kind: "permission_denied", name, message: "The sandbox has no " + what + " access.",
      hint: "This is by design. The sandbox can only call the tool functions found with search; do everything else with plain JavaScript.",
    };
  }
  const where = userStack(e);
  return { kind: "runtime", name: name ?? "Error", message, line: where.line, column: where.column, stack: where.stack, hint: "Fix the code at the reported line and try again." };
}

let finished = false;
function finish(message: Record<string, unknown>) {
  if (finished) return;
  finished = true;
  send(message);
  Deno.exit(0);
}
const fail = (error: Err) => finish({ t: "fail", error });

addEventListener("unhandledrejection", (ev) => { ev.preventDefault(); fail(classify(ev.reason)); });
addEventListener("error", (ev) => { ev.preventDefault(); fail(classify(ev.error ?? ev.message)); });

// Loading the model's code. Two forms (spec 6.1). The prefix stays on line 1, so line numbers match the model's own code.
const dataUrl = (text: string) => "data:text/typescript;base64," + btoa(unescape(encodeURIComponent(text)));
const looksLikeFunction = (code: string) => /^\s*(async\b|\(|function\b|[A-Za-z_$][\w$]*\s*=>)/.test(code);

function syntaxError(e: unknown): Err {
  const text = e instanceof Error ? e.message : String(e);
  const first = text.split("\n")[0].replace(/^(SyntaxError|TypeError|Error):\s*/, "");
  const m = text.match(/data:text\/typescript;base64,[^\s)]*?:(\d+):(\d+)/);
  return {
    kind: "syntax", name: "SyntaxError", message: first || "The code could not be parsed.",
    line: m ? Number(m[1]) : undefined, column: m ? Number(m[2]) : undefined,
    hint: "Fix the syntax at the reported line and column.",
  };
}

async function load(code: string): Promise<{ default: unknown } | Err> {
  const forms = [
    "const __x = (" + code + "\n);\nexport default __x;",
    "export default async function __body(){" + code + "\n}",
  ];
  const errors: unknown[] = [];
  for (const text of forms) {
    try {
      return await import(dataUrl(text));
    } catch (e) {
      errors.push(e);
    }
  }
  return syntaxError(looksLikeFunction(code) ? errors[0] : errors[1]);
}

try {
  const mod = await load(init.code);
  if ("kind" in mod) {
    fail(mod);
  } else {
    const value = typeof mod.default === "function" ? await (mod.default as () => unknown)() : await mod.default;
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch (e) {
      fail({ kind: "serialization", message: "The result could not be converted to JSON: " + (e as Error).message, hint: "Return plain data: strings, numbers, booleans, arrays and objects." });
    }
    if (json === undefined) json = "null";
    const size = enc.encode(json).length;
    if (size > init.maxResultBytes) {
      finish({
        t: "fail", preview: json.slice(0, 200),
        error: {
          kind: "output_limit", message: "The result is " + size + " bytes, over the limit of " + init.maxResultBytes + " bytes.",
          hint: "Filter, slice or summarize the data in your code and return only what you need.",
        },
      });
    }
    finish({ t: "done", result: json });
  }
} catch (e) {
  fail(classify(e));
}
