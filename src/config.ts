/**
 * Project configuration: reads `storefront-checks.config.json` and the element map from the
 * project folder (the current working directory). Paths come back absolute.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type CrawlerSignatureConfig, TRANSPORT_ENV, TRANSPORTS, type Transport, type UnsignedReason, unsignedReason } from "./crawler";
import { type RunEnvironment, runEnvironment } from "./environment";
import { readThemeLines, resolveTheme, type ThemeSource, themeVariable } from "./theme";

export const CONFIG_FILE = "storefront-checks.config.json";
/** Set by the CLI from `--target` so the Playwright and test-generator processes load the same target. */
export const TARGET_ENV = "STOREFRONT_CHECKS_TARGET";
/** Set by `run --out <dir>` (or directly) so several runs in one job keep separate results; replaces `outputDir`. */
export const OUT_ENV = "STOREFRONT_CHECKS_OUT";
/** Upper bound of `parallel.jobs`: each job unlocks the store and adds its own page loads. */
export const MAX_JOBS = 12;
/** Upper bound of a pause after `timing.unsignedPauseFactor` is applied. */
export const MAX_PAUSE_MS = 120_000;

export type ProjectConfig = {
  root: string;
  /** Name of the selected target, or null for a project with a single top-level store. */
  target: string | null;
  /** Storefront origin, e.g. `https://example.myshopify.com`. */
  origin: string;
  /** The theme this run checks: env `THEME_ID`, else the local choice (local runs only), else the config's. */
  themeId: string;
  themeSource: ThemeSource;
  /** `themeId` as the config file sets it; "" when only the environment or the local choice sets one. */
  configThemeId: string;
  /** Why a local choice in the file was ignored; null when there is none or it is used. */
  themeNote: string | null;
  passwordEnv: string;
  features: string;
  elements: string;
  /** The store profile (Markdown); `@known-limitation:<id>` scenarios must have an entry in it. */
  profile: string;
  outputDir: string;
  functional: boolean;
  /** `mode: "report"` lists violations in the summary and never fails the run. */
  accessibility: { pages: string[]; failOn: string[]; mode: "fail" | "report" } | null;
  visual: boolean;
  /** Leave out zero-priced cart lines (auto-added free samples) when checking the cart. */
  ignoreZeroPriceCartLines: boolean;
  /** After DOMContentLoaded, how long a page open waits for the full "load" event before acting. */
  loadWaitMs: number;
  /** Pause before a test's first page open; already multiplied by `pauseFactor`, at most MAX_PAUSE_MS. */
  pauseBetweenScenariosMs: number;
  /** Pause before every further page open the package makes; already multiplied by `pauseFactor`, at most MAX_PAUSE_MS. */
  pauseBetweenPagesMs: number;
  /** `timing.unsignedPauseFactor` on an unsigned run, else 1. */
  pauseFactor: number;
  /** Wait after the store refused a scenario, before anything opens a page again (Retry-After wins, capped at 120 s). */
  blockedBackoffMs: number;
  /** How long a visibility step waits for its element or text. */
  visibleTimeoutMs: number;
  /** Shopify crawler signature: names of the env vars holding its two values; null when not configured. */
  crawlerSignature: CrawlerSignatureConfig | null;
  /** Why a configured signature is not used in this run; `crawlerSignature` is then null. Null when it is used or not configured. */
  unsigned: UnsignedReason | null;
  environment: RunEnvironment;
  /** How many CI jobs share the scenarios (`run --shard i/N`); Playwright still runs one browser per job. */
  parallelJobs: number;
};

type RawTarget = { store?: string; themeId?: string | number; passwordEnv?: string; crawlerSignature?: Partial<CrawlerSignatureConfig> };

type RawConfig = RawTarget & {
  targets?: Record<string, RawTarget>;
  features?: string;
  elements?: string;
  profile?: string;
  outputDir?: string;
  checks?: {
    functional?: boolean;
    accessibility?: false | { pages?: string[]; failOn?: string[]; mode?: "fail" | "report" };
    visual?: boolean;
  };
  cart?: { ignoreZeroPriceLines?: boolean };
  parallel?: { jobs?: number };
  timing?: { loadWaitSeconds?: number; pauseBetweenScenariosSeconds?: number; pauseBetweenPagesSeconds?: number; blockedBackoffSeconds?: number; visibleTimeoutSeconds?: number; unsignedPauseFactor?: number };
};

function fail(message: string): never {
  throw new Error(`storefront-checks config: ${message}`);
}

/**
 * The target to use: the one named (by `--target`, passed on through TARGET_ENV), else the only one.
 * A target's missing fields fall back to the top-level ones.
 */
function pickTarget(raw: RawConfig, wanted: string | undefined): { name: string | null; fields: RawTarget } {
  const names = Object.keys(raw.targets ?? {});
  if (names.length === 0) {
    if (wanted) fail(`--target ${wanted} was given, but the config defines no "targets"`);
    return { name: null, fields: raw };
  }
  const name = wanted ?? (names.length === 1 ? names[0] : undefined);
  if (!name) fail(`the config defines several targets (${names.join(", ")}); choose one with --target <name>`);
  if (!names.includes(name)) fail(`no target named "${name}"; the config defines ${names.join(", ")}`);
  if (!/^[\w-]+$/.test(name)) fail(`target name "${name}" may hold only letters, digits, "-" and "_"`);
  return { name, fields: { ...raw, ...raw.targets?.[name] } };
}

function readRaw(root: string): RawConfig {
  const file = resolve(root, CONFIG_FILE);
  if (!existsSync(file)) fail(`${CONFIG_FILE} not found in ${root}`);
  return JSON.parse(readFileSync(file, "utf8")) as RawConfig;
}

function jobsOf(raw: RawConfig): number {
  const jobs = raw.parallel?.jobs ?? 1;
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > MAX_JOBS) fail(`"parallel.jobs" must be a whole number from 1 to ${MAX_JOBS}`);
  return jobs;
}

/** `parallel.jobs` alone: needs no target, store or secret, so `matrix` works before anything is set up. */
export function parallelJobs(root = process.cwd()): number {
  return jobsOf(readRaw(root));
}

/** The config file as written, for `config` to compare with the schema. */
export function rawConfig(root = process.cwd()): Record<string, unknown> {
  return readRaw(root) as Record<string, unknown>;
}

export function loadConfig(root = process.cwd(), wanted = process.env[TARGET_ENV] || undefined): ProjectConfig {
  const raw = readRaw(root);
  const { name: target, fields } = pickTarget(raw, wanted);

  // With targets, an ambient STORE_DOMAIN or THEME_ID would point every target at one store, so they apply only without targets.
  const env: NodeJS.ProcessEnv = target ? {} : process.env;
  const store = (env.STORE_DOMAIN || fields.store || "").trim().replace(/\/+$/, "");
  if (!store) fail(`"store" is not set${target ? ` for target "${target}"` : " (or set STORE_DOMAIN)"}`);
  const environment = runEnvironment();
  const configThemeId = String(fields.themeId ?? "").trim();
  const variable = themeVariable(store);
  const theme = resolveTheme({ workflow: env.THEME_ID, local: readThemeLines(root).get(variable), config: configThemeId, environment, variable });
  if (!/^\d+$/.test(theme.themeId)) fail(`"themeId" must be a numeric theme id${target ? ` for target "${target}"` : " (or set THEME_ID)"}`);

  const seconds = (key: Exclude<keyof NonNullable<RawConfig["timing"]>, "unsignedPauseFactor">, fallback: number, min = 0): number => {
    const v = raw.timing?.[key] ?? fallback;
    if (typeof v !== "number" || !(v >= min && v <= 120)) fail(`"timing.${key}" must be a number of seconds from ${min} to 120`);
    return v * 1000;
  };
  const a11y = raw.checks?.accessibility;
  const sig = fields.crawlerSignature;
  if (sig) {
    const name = (v: unknown) => typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v);
    if (!name(sig.inputEnv) || !name(sig.signatureEnv)) fail(`"crawlerSignature" needs "inputEnv" and "signatureEnv", the names of two environment variables (the values never go in the config)`);
    const transport = process.env[TRANSPORT_ENV] || sig.transport;
    if (transport !== undefined && !TRANSPORTS.includes(transport as Transport)) fail(`"crawlerSignature.transport" (or ${TRANSPORT_ENV}) must be "refetch" or "browser"`);
    if (transport) sig.transport = transport as Transport;
    if (sig.expires !== undefined && !(typeof sig.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sig.expires) && !Number.isNaN(Date.parse(sig.expires)))) fail(`"crawlerSignature.expires" must be a date written YYYY-MM-DD`);
  }
  const jobs = jobsOf(raw);
  const unsigned = sig ? unsignedReason(sig as CrawlerSignatureConfig, environment) : null;
  const factor = raw.timing?.unsignedPauseFactor ?? 2;
  if (typeof factor !== "number" || !(factor >= 1 && factor <= 10)) fail(`"timing.unsignedPauseFactor" must be a number from 1 to 10`);
  const pauseFactor = sig && !unsigned ? 1 : factor;
  // Configured pauses are at most 120 s, so the cap never lowers one below what the config says.
  const paused = (ms: number) => Math.min(ms * pauseFactor, MAX_PAUSE_MS);
  const out = process.env[OUT_ENV]?.trim();
  const outputDir = resolve(root, raw.outputDir ?? ".storefront-checks");
  return {
    root,
    target,
    origin: /^https?:\/\//.test(store) ? store : `https://${store}`,
    themeId: theme.themeId,
    themeSource: theme.themeSource,
    configThemeId,
    themeNote: theme.note,
    passwordEnv: fields.passwordEnv ?? "STORE_PASSWORD",
    features: resolve(root, raw.features ?? "checks/features"),
    elements: resolve(root, raw.elements ?? "checks/elements.json"),
    profile: resolve(root, raw.profile ?? "checks/store-profile.md"),
    outputDir: out ? resolve(root, out) : target ? resolve(outputDir, target) : outputDir,
    functional: raw.checks?.functional ?? true,
    accessibility: a11y ? { pages: a11y.pages ?? ["home"], failOn: a11y.failOn ?? ["critical"], mode: a11y.mode === "report" ? "report" : "fail" } : null,
    visual: raw.checks?.visual ?? false,
    ignoreZeroPriceCartLines: raw.cart?.ignoreZeroPriceLines ?? false,
    loadWaitMs: seconds("loadWaitSeconds", 20),
    pauseBetweenScenariosMs: paused(seconds("pauseBetweenScenariosSeconds", 10)),
    pauseBetweenPagesMs: paused(seconds("pauseBetweenPagesSeconds", 2, 1)),
    pauseFactor,
    blockedBackoffMs: seconds("blockedBackoffSeconds", 60, 1),
    visibleTimeoutMs: seconds("visibleTimeoutSeconds", 10, 1),
    crawlerSignature: sig && !unsigned ? { inputEnv: sig.inputEnv!, signatureEnv: sig.signatureEnv!, ...(sig.expires ? { expires: sig.expires } : {}), ...(sig.transport ? { transport: sig.transport } : {}) } : null,
    unsigned,
    environment,
    parallelJobs: jobs,
  };
}

/** One element map entry; see docs/steps.md for the fields. */
export type ElementSpec = {
  role?: string;
  name?: string;
  level?: number;
  checked?: boolean;
  css?: string;
  hasText?: string;
  within?: string;
  inside?: string;
};

export type ElementMap = {
  pages: Record<string, string>;
  elements: Record<string, ElementSpec>;
  options?: Record<string, string>;
  overlays?: { dismiss?: string[]; hide?: string[] };
};

export function loadElementMap(config: ProjectConfig): ElementMap {
  if (!existsSync(config.elements)) fail(`element map not found at ${config.elements}`);
  const map = JSON.parse(readFileSync(config.elements, "utf8")) as ElementMap;
  return { ...map, pages: map.pages ?? {}, elements: map.elements ?? {} };
}
