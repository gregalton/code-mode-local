import { DEFAULT_LIMITS, type Limits } from "./types.ts";

// Spec section 3.2: harness configuration file.

export interface UpstreamConfig { name: string; command: string; args?: string[]; env?: Record<string, string> }
export interface HarnessConfig { upstreams: UpstreamConfig[]; limits: Limits }

const MAX_TIMEOUT_MS = 60_000;

/** configDir, when given, replaces the literal text ${CONFIG_DIR} in an upstream's command, args and env values, so a config can point at files next to it. */
export function parseConfig(text: string, configDir?: string): HarnessConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error("config is not valid JSON: " + (e as Error).message);
  }
  if (typeof raw !== "object" || raw === null) throw new Error("config must be a JSON object");
  const cfg = raw as Record<string, unknown>;
  for (const key of Object.keys(cfg)) if (key !== "upstreams" && key !== "limits") throw new Error("config: unknown key \"" + key + "\"");
  if (!Array.isArray(cfg.upstreams) || cfg.upstreams.length === 0) throw new Error("config: \"upstreams\" must be a non-empty array");
  const names = new Set<string>();
  const upstreams = cfg.upstreams.map((u, i): UpstreamConfig => {
    const o = u as Record<string, unknown>;
    if (typeof o?.name !== "string" || !o.name) throw new Error("config: upstreams[" + i + "].name must be a non-empty string");
    if (typeof o.command !== "string" || !o.command) throw new Error("config: upstream \"" + o.name + "\" needs a command");
    if (names.has(o.name)) throw new Error("config: duplicate upstream name \"" + o.name + "\"");
    names.add(o.name);
    const fill = (s: string) => (configDir === undefined ? s : s.replaceAll("${CONFIG_DIR}", configDir));
    const env = Object.fromEntries(Object.entries((o.env as Record<string, string> | undefined) ?? {}).map(([k, v]) => [k, fill(String(v))]));
    return { name: o.name, command: fill(o.command), args: ((o.args as string[] | undefined) ?? []).map((a) => fill(String(a))), env };
  });
  const limits: Limits = { ...DEFAULT_LIMITS };
  for (const [key, value] of Object.entries((cfg.limits ?? {}) as Record<string, unknown>)) {
    if (!(key in DEFAULT_LIMITS)) throw new Error("config: unknown limit \"" + key + "\"");
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("config: limit \"" + key + "\" must be a positive number");
    limits[key as keyof Limits] = value;
  }
  limits.timeoutMs = Math.min(limits.timeoutMs, MAX_TIMEOUT_MS);
  return { upstreams, limits };
}
