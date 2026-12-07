/** Pure helpers for the CLI's arguments and the installed version; they load without a project. */

/** Set by the CLI for the Playwright process when a `--grep` leaves out the accessibility scans. */
export const SKIP_ACCESSIBILITY_ENV = "STOREFRONT_CHECKS_SKIP_ACCESSIBILITY";

/** The `--grep` / `-g` pattern among Playwright arguments, or undefined. */
export function grepOf(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--grep" || a === "-g") return args[i + 1];
    if (a.startsWith("--grep=")) return a.slice("--grep=".length);
  }
  return undefined;
}

/** Accessibility scans run without `--grep`, or when the grep names the word "accessibility". */
export function accessibilityWanted(args: string[]): boolean {
  const grep = grepOf(args);
  return grep === undefined || /accessibility/i.test(grep);
}

/**
 * A warning when the project's dependency specifier pins a tag (`...#v1.2.3`) that differs from the
 * installed package version, else null.
 */
export function versionMismatch(specifier: string | undefined, installed: string): string | null {
  const tag = specifier?.match(/#v?(\d+\.\d+\.\d+[\w.-]*)$/)?.[1];
  if (!tag || tag === installed) return null;
  return `storefront-checks: package.json asks for v${tag} but v${installed} is installed. A local package-lock.json may pin the old commit: delete it and node_modules, run npm install, and check with npm ls storefront-checks.`;
}

/** A Playwright argument that would run browsers in parallel, or undefined. */
export function parallelArg(args: string[]): string | undefined {
  return args.find((a) => a === "--fully-parallel" || a === "-j" || a === "--workers" || a.startsWith("--workers=") || /^-j\d/.test(a));
}

/** The `--repeat-each` count, 1 when not given. */
export function repeatCount(args: string[]): number {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--repeat-each") return Number(args[i + 1]) || 1;
    if (args[i].startsWith("--repeat-each=")) return Number(args[i].slice("--repeat-each=".length)) || 1;
  }
  return 1;
}

/** One CI job's part of a run split with `run --shard <index>/<total>`. */
export type Shard = { index: number; total: number };

/**
 * Takes `--shard i/N` (or `--shard=i/N`) out of the arguments, so Playwright never shards by file
 * itself. `error` is set for a malformed value or an index outside 1..N.
 */
export function takeShard(args: string[], maxTotal: number): { shard: Shard | null; rest: string[]; error?: string } {
  const i = args.findIndex((a) => a === "--shard" || a.startsWith("--shard="));
  if (i === -1) return { shard: null, rest: args };
  const inline = args[i].startsWith("--shard=");
  const value = inline ? args[i].slice("--shard=".length) : args[i + 1];
  const rest = [...args.slice(0, i), ...args.slice(i + (inline ? 1 : 2))];
  const m = value?.match(/^(\d+)\/(\d+)$/);
  if (!m) return { shard: null, rest, error: "--shard needs <index>/<total>, e.g. --shard 2/3" };
  const shard = { index: Number(m[1]), total: Number(m[2]) };
  if (shard.total < 1 || shard.total > maxTotal) return { shard: null, rest, error: `--shard ${value}: the total must be from 1 to ${maxTotal}` };
  if (shard.index < 1 || shard.index > shard.total) return { shard: null, rest, error: `--shard ${value}: the index must be from 1 to ${shard.total}` };
  return { shard, rest };
}

/** Set by the CLI for the Playwright process: `1` runs a visible browser (`run --show`). */
export const SHOW_ENV = "STOREFRONT_CHECKS_SHOW";
/** The pause in milliseconds around each highlighted action or assertion under `--show`. */
export const SLOW_ENV = "STOREFRONT_CHECKS_SLOW_MS";
/** Set by the CLI for the Playwright process: `1` writes the walkthrough screenshots. */
export const WALKTHROUGH_ENV = "STOREFRONT_CHECKS_WALKTHROUGH";
export const DEFAULT_SLOW_MS = 1000;
export const MAX_SLOW_MS = 3000;

/** How a QA engineer can follow a run: a visible browser, its slow-motion pause, and the walkthrough file. */
export type Watch = { show: boolean; slowMs: number; walkthrough: boolean };

/**
 * Takes `--show`, `--slow <ms>` and `--walkthrough` out of the arguments, which Playwright would refuse.
 * Only `--show` (local) or `--walkthrough` writes the walkthrough, so a headless run keeps the last one. `--show` is refused in CI.
 */
export function takeWatch(args: string[], environment: "ci" | "local"): { watch: Watch; rest: string[]; error?: string } {
  const rest: string[] = [];
  let show = false;
  let asked = false;
  let slow: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--show") show = true;
    else if (a === "--walkthrough") asked = true;
    else if (a === "--slow") slow = args[++i] ?? "";
    else if (a.startsWith("--slow=")) slow = a.slice("--slow=".length);
    else rest.push(a);
  }
  const watch: Watch = { show, slowMs: DEFAULT_SLOW_MS, walkthrough: show || asked };
  if (show && environment === "ci") return { watch, rest, error: "run --show opens a visible browser and is for a local run only; a CI run has no screen. Use --walkthrough in CI for step screenshots." };
  if (slow !== undefined) {
    if (!show) return { watch, rest, error: "--slow works only together with --show" };
    if (!/^\d+$/.test(slow) || Number(slow) > MAX_SLOW_MS) return { watch, rest, error: `--slow needs a whole number of milliseconds from 0 to ${MAX_SLOW_MS}` };
    watch.slowMs = Number(slow);
  }
  return { watch, rest };
}
