/** Type-check TypeScript text with the real compiler ('deno check'). Returns null when it passes, else the compiler output. */
export async function denoCheck(source: string): Promise<string | null> {
  const dir = await Deno.makeTempDir({ prefix: "code-mode-check-" });
  const file = dir + "/decl.ts";
  try {
    await Deno.writeTextFile(file, source + "\nexport {};\n");
    const out = await new Deno.Command("deno", { args: ["check", file], stdout: "piped", stderr: "piped" }).output();
    return out.success ? null : new TextDecoder().decode(out.stderr);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
