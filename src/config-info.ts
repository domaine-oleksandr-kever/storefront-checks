/**
 * `storefront-checks config`: prints every config key the schema describes, with the effective
 * value, whether it was set or is the default, and a one-line explanation. Keys in the file that
 * the schema does not know are listed as warnings.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, rawConfig } from "./config";

export const SCHEMA_FILE = join(__dirname, "..", "storefront-checks.schema.json");

type SchemaNode = { description?: string; default?: unknown; properties?: Record<string, SchemaNode>; additionalProperties?: boolean | SchemaNode; $ref?: string; enum?: unknown[]; oneOf?: SchemaNode[] };
export type KeyInfo = { key: string; description: string; default: unknown; allowed?: unknown[] };

export function loadSchema(): SchemaNode & { $defs?: Record<string, SchemaNode> } {
  return JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as SchemaNode;
}

/** Every leaf key of the schema as a dotted path; a target's keys appear as `targets.<name>.<key>`. */
export function schemaKeys(schema = loadSchema()): KeyInfo[] {
  const defs = (schema as { $defs?: Record<string, SchemaNode> }).$defs ?? {};
  const resolveRef = (n: SchemaNode) => (n.$ref ? (defs[n.$ref.replace("#/$defs/", "")] ?? n) : n);
  const out: KeyInfo[] = [];
  const walk = (node: SchemaNode, path: string[]) => {
    const n = resolveRef(node);
    // A key that is either `false` or an object (checks.accessibility) is described by its object branch.
    const props = n.properties ?? n.oneOf?.find((b) => b.properties)?.properties;
    if (props && path.length) out.push({ key: path.join("."), description: n.description ?? "", default: n.default });
    if (!props && typeof n.additionalProperties === "object") {
      out.push({ key: path.join("."), description: n.description ?? "", default: n.default });
      walk(n.additionalProperties, [...path, "<name>"]);
      return;
    }
    if (!props) {
      out.push({ key: path.join("."), description: n.description ?? "", default: n.default, ...(n.enum ? { allowed: n.enum } : {}) });
      return;
    }
    for (const [k, child] of Object.entries(props)) walk(child, [...path, k]);
  };
  walk(schema, []);
  return out;
}

/** Blocks that are off unless written; their keys are shown only when the block is set. */
const OPTIONAL_BLOCKS = ["crawlerSignature", "checks.accessibility"];

const at = (raw: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), raw);

/** Dotted paths in the config file that the schema does not describe. */
export function unknownKeys(raw: Record<string, unknown>, keys = schemaKeys()): string[] {
  const known = new Set(keys.map((k) => k.key));
  const found: string[] = [];
  const walk = (v: unknown, path: string[]) => {
    const generic = path.map((p, i) => (path[i - 1] === "targets" ? "<name>" : p)).join(".");
    if (path.length && !known.has(generic)) return found.push(path.join("."));
    const leaf = keys.find((k) => k.key === generic && !keys.some((o) => o.key.startsWith(`${generic}.`)));
    if (leaf || !v || typeof v !== "object" || Array.isArray(v)) return;
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) walk(child, [...path, k]);
  };
  walk(raw, []);
  return found;
}

export function printConfig(): number {
  const raw = rawConfig();
  const keys = schemaKeys();
  let problem: string | undefined;
  let effective: ReturnType<typeof loadConfig> | undefined;
  try {
    effective = loadConfig();
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  const fromEnv: Record<string, string | undefined> = effective
    ? {
        store: new URL(effective.origin).host,
        themeId: effective.themeId,
        outputDir: effective.outputDir,
        ...(effective.pauseFactor > 1 ? { "timing.pauseBetweenScenariosSeconds": String(effective.pauseBetweenScenariosMs / 1000), "timing.pauseBetweenPagesSeconds": String(effective.pauseBetweenPagesMs / 1000) } : {}),
      }
    : {};
  const show = (v: unknown) => (v === undefined ? "none" : JSON.stringify(v));
  const off = OPTIONAL_BLOCKS.filter((b) => !at(raw, b.split(".")));
  for (const k of keys) {
    if (k.key.includes("<name>") || k.key === "$schema" || off.some((b) => k.key.startsWith(`${b}.`))) continue;
    const parts = k.key.split(".");
    if (off.includes(k.key)) {
      console.log(`${k.key} = off (default)\n    ${k.description}`);
      continue;
    }
    const set = at(raw, parts);
    const value = set !== undefined ? set : k.default;
    const resolved = fromEnv[k.key] !== undefined && String(fromEnv[k.key]) !== String(set) ? ` (in effect: ${fromEnv[k.key]})` : "";
    if (keys.some((o) => o.key.startsWith(`${k.key}.`)) && k.key !== "targets") continue;
    console.log(`${k.key} = ${show(value)}${set !== undefined ? "" : " (default)"}${resolved}${k.allowed ? ` [${k.allowed.map((a) => JSON.stringify(a)).join(" | ")}]` : ""}\n    ${k.description}`);
  }
  if (effective?.target) console.log(`\ntarget in use: ${effective.target}`);
  const unknown = unknownKeys(raw, keys);
  for (const u of unknown) console.warn(`storefront-checks config: "${u}" is not a known key; the runner ignores it`);
  if (problem) {
    console.error(problem);
    return 2;
  }
  return unknown.length ? 1 : 0;
}
