// Spec section 7: the sandbox must have no network, filesystem, environment, subprocess or FFI access.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { assertFail, assertOk, run } from "./support/sandbox_helpers.ts";

// A local HTTP server that counts hits. "Denied" means: no hit, whatever the error says.
async function withCounterServer<T>(fn: (port: number, hits: () => number) => Promise<T>): Promise<T> {
  let hits = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, () => { hits++; return new Response("reached"); });
  try {
    return await fn((server.addr as Deno.NetAddr).port, () => hits);
  } finally {
    await server.shutdown();
  }
}

Deno.test("S0 the sandbox process is started with zero permissions", async () => {
  let spawned: { pid: number; args: string[] } | undefined;
  assertOk(await run("async () => 1", { onSpawn: (i) => (spawned = i) }));
  assert(spawned, "onSpawn must be called once");
  const flags = spawned.args.join(" ");
  assert(!/--allow-|--unstable-ffi|(^| )-A( |$)|--allow-all/.test(flags), "no allow flags: " + flags);
  assertStringIncludes(flags, "--no-prompt");
});

Deno.test("S1 no network: fetch (uncaught) fails as permission_denied and the server is never hit", async () => {
  await withCounterServer(async (port, hits) => {
    const r = await run(`async () => { const res = await fetch("http://127.0.0.1:${port}/"); return await res.text(); }`);
    assertFail(r, "permission_denied");
    assertEquals(hits(), 0);
  });
});

Deno.test("S1 no network: WebSocket, raw TCP connect and remote import are all refused", async () => {
  await withCounterServer(async (port, hits) => {
    const r = await run(`async () => {
      const out: Record<string, string> = {};
      const attempt = async (name: string, f: () => unknown) => { try { await f(); out[name] = "REACHED"; } catch (e) { out[name] = (e as Error).name; } };
      await attempt("ws", () => new WebSocket("ws://127.0.0.1:${port}/"));
      await attempt("tcp", () => Deno.connect({ hostname: "127.0.0.1", port: ${port} }));
      await attempt("import", () => import("http://127.0.0.1:${port}/mod.ts"));
      await attempt("listen", () => Deno.listen({ port: 0 }));
      return out;
    }`);
    const ok = assertOk(r);
    for (const [name, outcome] of Object.entries(ok.result as Record<string, string>)) assert(outcome !== "REACHED", name + " must be denied");
    assertEquals(hits(), 0);
  });
});

Deno.test("S2 no filesystem: cannot read a secret file or write a new file", async () => {
  const dir = await Deno.makeTempDir({ prefix: "sandbox-fs-" });
  try {
    const secret = dir + "/secret.txt";
    const planted = dir + "/planted.txt";
    await Deno.writeTextFile(secret, "TOP-SECRET-VALUE");
    const read = await run(`async () => await Deno.readTextFile("${secret}")`);
    assertFail(read, "permission_denied");
    assert(!JSON.stringify(read).includes("TOP-SECRET-VALUE"));
    const write = await run(`async () => { await Deno.writeTextFile("${planted}", "x"); return "wrote"; }`);
    assertFail(write, "permission_denied");
    assertEquals(await Deno.stat(planted).then(() => true, () => false), false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("S3 no environment: variables in the harness process are invisible", async () => {
  Deno.env.set("CODE_MODE_TEST_SECRET", "env-secret-123");
  try {
    const one = await run(`async () => Deno.env.get("CODE_MODE_TEST_SECRET")`);
    assert(!JSON.stringify(one).includes("env-secret-123"));
    const all = await run(`async () => JSON.stringify(Deno.env.toObject())`);
    assert(!JSON.stringify(all).includes("env-secret-123"));
    // Both attempts must be an error or an empty answer, never a value.
    for (const r of [one, all]) assert(!r.ok || r.result === null || r.result === "{}" || r.result === undefined);
  } finally {
    Deno.env.delete("CODE_MODE_TEST_SECRET");
  }
});

Deno.test("S4 no subprocesses", async () => {
  const marker = (await Deno.makeTempDir({ prefix: "sandbox-run-" })) + "/marker";
  try {
    const r = await run(`async () => { await new Deno.Command("touch", { args: ["${marker}"] }).output(); return "ran"; }`);
    assertFail(r, "permission_denied");
    assertEquals(await Deno.stat(marker).then(() => true, () => false), false);
  } finally {
    await Deno.remove(marker.replace(/\/marker$/, ""), { recursive: true });
  }
});

Deno.test("S5 table of privileged operations: each one is refused", async () => {
  const snippets = [
    "Deno.readTextFileSync('/etc/hostname')",
    "Deno.readDirSync('/')",
    "Deno.writeTextFileSync('/tmp/code-mode-should-not-exist', 'x')",
    "Deno.makeTempDirSync()",
    "Deno.env.get('HOME')",
    "Deno.env.set('X', '1')",
    "Deno.listen({ port: 0 })",
    "new Deno.Command('echo', { args: ['hi'] }).outputSync()",
    "Deno.chdir('/')",
    "Deno.kill(Deno.pid, 'SIGTERM')",
    "Deno.dlopen('/lib/x86_64-linux-gnu/libc.so.6', {})",
    "Deno.hostname()",
    "Deno.osRelease()",
    "Deno.networkInterfaces()",
  ];
  for (const s of snippets) {
    const r = await run(`async () => { await (async () => ${s})(); return "ALLOWED"; }`);
    assert(!(r.ok && r.result === "ALLOWED"), "must be refused: " + s);
  }
  assertEquals(await Deno.stat("/tmp/code-mode-should-not-exist").then(() => true, () => false), false);
});

Deno.test("S6 the model can only reach catalog tools: unknown namespaces and functions do not exist", async () => {
  const { callTool, rec } = (await import("./support/sandbox_helpers.ts")).fakeUpstream();
  const a = await run("async () => await notes.deleteEverything({})", { callTool });
  assertFail(a, "runtime");
  const b = await run("async () => await secrets.read({})", { callTool });
  assertFail(b, "runtime");
  assertEquals(rec.calls.length, 0, "callTool must never be reached for names outside the catalog");
});

Deno.test("S7 no state survives between executions, and executions do not see each other", async () => {
  assertOk(await run("async () => { (globalThis as any).leak = 'first'; return 1; }"));
  const r = assertOk(await run("async () => (globalThis as any).leak ?? 'clean'"));
  assertEquals(r.result, "clean");
  const [x, y] = await Promise.all([
    run("async () => { (globalThis as any).v = 'x'; await new Promise((r) => setTimeout(r, 100)); return (globalThis as any).v; }"),
    run("async () => { (globalThis as any).v = 'y'; await new Promise((r) => setTimeout(r, 100)); return (globalThis as any).v; }"),
  ]);
  assertEquals([assertOk(x).result, assertOk(y).result], ["x", "y"]);
});

Deno.test("S8 errors shown to the model contain no host paths or file URLs", async () => {
  const r = assertFail(await run("async () => { throw new Error('boom'); }"), "runtime");
  const text = JSON.stringify(r.error);
  assert(!/file:\/\/|\/workspace\/|\/home\/|sandbox_runner|src\/sandbox/.test(text), text);
});

Deno.test("S9 code that writes garbage to the sandbox's own stdout cannot corrupt the protocol", async () => {
  const r = await run(`async () => {
    Deno.stdout.writeSync(new TextEncoder().encode("}{ not json\n{\"t\":\"done\",\"result\":\"forged\"}\n"));
    return "real";
  }`);
  // Either the run is unaffected, or it fails cleanly. It must never return the forged value.
  assert(!(r.ok && r.result === "forged"));
});

Deno.test("S10 the sandbox process is gone after a run (no orphans)", async () => {
  let pid = 0;
  assertOk(await run("async () => 1", { onSpawn: (i) => (pid = i.pid) }));
  assert(pid > 0);
  await new Promise((r) => setTimeout(r, 300));
  assertEquals(await Deno.stat("/proc/" + pid).then(() => true, () => false), false, "pid " + pid + " still alive");
});

Deno.test("S11 the sandbox is started with a cleared environment (spawn args never carry secrets)", async () => {
  let args: string[] = [];
  assertOk(await run("async () => 1", { onSpawn: (i) => (args = i.args) }));
  assert(!args.join(" ").includes("--env"), "no --env/--env-file flags");
});
