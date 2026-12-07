/**
 * diagnosis.json: one compact file per run (and per shard) with the evidence an agent needs to
 * explain a non-passing scenario without reading logs. `combine` merges the shards' files, and
 * `storefront-checks ci` reads it from a pull request run's artifact. Never holds a secret: the
 * whole file goes through `redact` before it is written.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocumentResponse, RefusedPath } from "./blocks";
import type { ProjectConfig } from "./config";
import type { Summary } from "./summary";
import type { ThemeSource } from "./theme";

export const DIAGNOSIS_FILE = "diagnosis.json";
export const DIAGNOSIS_FORMAT = 1;
/** Downloads of `storefront-checks ci` live here, under the output folder; local readers skip it. */
export const CI_FOLDER = "ci";
export const MAX_EVENTS = 10;
export const MAX_TEXT = 300;
export const MAX_SNAPSHOT_BYTES = 8 * 1024;
export const EVIDENCE_ANNOTATION = "storefront-checks:evidence";

/** A failed store request: an HTTP status of 400 or more, or a network failure (`failure`). */
export type FailedRequest = { method: string; path: string; status?: number; failure?: string };
/** What the fixture records during a test; the request and console lists cover the failing step only. */
export type RawEvidence = { themeServed: string | null; failedRequests?: FailedRequest[]; consoleErrors?: string[]; refusals?: RefusedPath[] };

export type ScenarioDiagnosis = {
  check: string;
  scenario: string;
  outcome: string;
  shard?: number;
  /** `Shopify.theme.id` read from the page at the end of the scenario; null when the page did not expose it. */
  themeServed: string | null;
  documents: DocumentResponse[];
  step?: string;
  message?: string;
  expected?: string;
  received?: string;
  observed?: Record<string, string | number>;
  refusals?: RefusedPath[];
  serverErrors?: RefusedPath[];
  failedRequests?: FailedRequest[];
  consoleErrors?: string[];
  /** Accessible tree of the page at failure (Playwright's error-context.md), cut at MAX_SNAPSHOT_BYTES. */
  snapshot?: string;
  error?: string;
};

export type Diagnosis = {
  format: number;
  packageVersion: string;
  environment: "ci" | "local";
  target: string | null;
  store: string;
  themeId: string;
  /** Where `themeId` came from: the workflow's THEME_ID, the QA engineer's local choice, or the config. */
  themeSource?: ThemeSource;
  signature: { state: string; label: string };
  pauses: { beforeScenarioMs: number; beforePageMs: number; factor: number };
  pageLoads: number | null;
  setupErrors: string[];
  exitCode: 0 | 1 | 2;
  shard: { index: number; total: number } | null;
  attempt: number | null;
  finishedAt: string;
  refusals: { refused: number; other: number; stopped: boolean; requests: RefusedPath[] };
  storeErrors: { count: number; requests: RefusedPath[] };
  scenarios: ScenarioDiagnosis[];
  /** Set by `combine`: the shards merged into this file. */
  combined?: boolean;
  shards?: { index: number; total: number; exitCode: number | null }[];
};

const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Removes the query string of every URL in `text`, so tokens and customer data in parameters never reach the file. */
export function stripQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#"'<>()]+)\?[^\s#"'<>()]*/g, "$1");
}

/** Appends to a list that keeps only its last `max` entries. */
export function pushCapped<T>(list: T[], item: T, max = MAX_EVENTS): void {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}

/** Lists capped, console texts without query strings and clipped; secrets are redacted before anything is cut. */
export function shapeEvidence(raw: RawEvidence | null, redact: (s: string) => string): Pick<ScenarioDiagnosis, "themeServed" | "failedRequests" | "consoleErrors" | "refusals"> {
  const failedRequests = (raw?.failedRequests ?? []).slice(-MAX_EVENTS).map((r) => ({ ...r, path: stripQueries(r.path).split("?")[0], ...(r.failure ? { failure: clip(redact(r.failure), 120) } : {}) }));
  const consoleErrors = (raw?.consoleErrors ?? []).slice(-MAX_EVENTS).map((t) => clip(stripQueries(redact(t))));
  return {
    themeServed: raw?.themeServed == null ? null : String(raw.themeServed),
    ...(failedRequests.length ? { failedRequests } : {}),
    ...(consoleErrors.length ? { consoleErrors } : {}),
    ...(raw?.refusals?.length ? { refusals: raw.refusals } : {}),
  };
}

/** The accessible tree from an error-context.md file, redacted and then cut to MAX_SNAPSHOT_BYTES. */
export function snapshotText(file: string | undefined, redact: (s: string) => string): string | undefined {
  if (!file || !existsSync(file)) return undefined;
  const raw = readFileSync(file, "utf8");
  // error-context.md also holds instructions, test info and source; only the page tree is evidence.
  // Playwright writes it as "# Page snapshot", or as a yaml block under the assertion's error.
  const start = raw.indexOf("# Page snapshot");
  const yaml = [...raw.matchAll(/```yaml\n([\s\S]*?)\n```/g)].at(-1)?.[1];
  const section = start !== -1 ? raw.slice(start).split(/\n(?=# )/)[0] : yaml !== undefined ? `# Page snapshot\n\n\`\`\`yaml\n${yaml}\n\`\`\`` : raw;
  const text = redact(section).trim();
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= MAX_SNAPSHOT_BYTES) return text;
  return `${bytes.subarray(0, MAX_SNAPSHOT_BYTES).toString("utf8").replace(/�+$/, "")}\n… (cut at ${MAX_SNAPSHOT_BYTES / 1024} KB; the full page state is in the run's error-context.md)`;
}

/** The `Expected` and `Received` lines of an assertion error, without colour codes. */
export function expectedReceived(message: string | undefined): { expected?: string; received?: string } {
  const text = (message ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  const pick = (word: string) => text.match(new RegExp(`^\\s*${word}[^:\\n]{0,30}:\\s*(.+)$`, "m"))?.[1]?.trim();
  const expected = pick("Expected");
  const received = pick("Received");
  return { ...(expected ? { expected: clip(expected) } : {}), ...(received ? { received: clip(received) } : {}) };
}

/** This package's version, or "unknown". */
export function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
}

type DiagnosisConfig = Pick<ProjectConfig, "environment" | "target" | "origin" | "themeId" | "themeSource" | "pauseBetweenScenariosMs" | "pauseBetweenPagesMs" | "pauseFactor">;

/** The run's diagnosis from its summary; setup errors are the setup problem and every "could not check" setup row. */
export function buildDiagnosis(config: DiagnosisConfig, summary: Summary, shard: Diagnosis["shard"], attempt: number | null, now = new Date()): Diagnosis {
  const setupErrors = [...new Set([...(summary.setupProblem ? [summary.setupProblem] : []), ...summary.rows.filter((r) => r.check === "setup" && r.outcome === "could not check").map((r) => `${r.scenario}: ${r.message ?? ""}`)])];
  return {
    format: DIAGNOSIS_FORMAT,
    packageVersion: packageVersion(),
    environment: config.environment,
    target: config.target,
    store: new URL(config.origin).host,
    themeId: config.themeId,
    themeSource: config.themeSource,
    signature: { state: summary.signature.state, label: summary.signatureLabel },
    pauses: { beforeScenarioMs: config.pauseBetweenScenariosMs, beforePageMs: config.pauseBetweenPagesMs, factor: config.pauseFactor },
    pageLoads: summary.pageLoads,
    setupErrors,
    exitCode: summary.exitCode,
    shard,
    attempt,
    finishedAt: now.toISOString(),
    refusals: { refused: summary.refusals.refused, other: summary.refusals.other, stopped: summary.refusals.stopped, requests: summary.refusals.requests },
    storeErrors: { count: summary.storeErrors.count, requests: summary.storeErrors.requests },
    scenarios: summary.rows.map(({ check, scenario, outcome, step, message, observed, storeErrors, error, refused, evidence }) => ({
      check,
      scenario,
      outcome,
      themeServed: evidence?.themeServed ?? null,
      documents: evidence?.documents ?? [],
      ...(step ? { step } : {}),
      ...(message && outcome !== "pass" ? { message } : {}),
      ...(evidence?.expected ? { expected: evidence.expected } : {}),
      ...(evidence?.received ? { received: evidence.received } : {}),
      ...(observed ? { observed } : {}),
      ...(evidence?.refusals?.length ? { refusals: evidence.refusals } : refused?.length ? { refusals: refused } : {}),
      ...(storeErrors?.length ? { serverErrors: storeErrors } : {}),
      ...(evidence?.failedRequests ? { failedRequests: evidence.failedRequests } : {}),
      ...(evidence?.consoleErrors ? { consoleErrors: evidence.consoleErrors } : {}),
      ...(evidence?.snapshot ? { snapshot: evidence.snapshot } : {}),
      ...(error ? { error } : {}),
    })),
  };
}

/** The file content with every secret replaced, in raw and JSON-escaped form. */
export function serialise(diagnosis: Diagnosis, redact: (s: string) => string): string {
  return redact(JSON.stringify(diagnosis, null, 2));
}

export function writeDiagnosis(dir: string, diagnosis: Diagnosis, redact: (s: string) => string): void {
  writeFileSync(join(dir, DIAGNOSIS_FILE), serialise(diagnosis, redact));
}

export function readDiagnosis(file: string): Diagnosis | null {
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as Diagnosis;
    return Array.isArray(d.scenarios) ? d : null;
  } catch {
    return null;
  }
}

/** Every diagnosis.json under `dir` at any depth, leaving out the `ci/` downloads folder at its top. */
export function findDiagnoses(dir: string, skipCi = true): { file: string; diagnosis: Diagnosis }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => (f === DIAGNOSIS_FILE || f.endsWith(`/${DIAGNOSIS_FILE}`)) && !(skipCi && f.startsWith(`${CI_FOLDER}/`)))
    .flatMap((f) => {
      const diagnosis = readDiagnosis(join(dir, f));
      return diagnosis ? [{ file: join(dir, f), diagnosis }] : [];
    });
}

/**
 * One file from the shards' files: the latest attempt of each shard, scenarios tagged with their
 * shard, page loads summed, setup errors and refusals joined. Run-level facts come from the first
 * shard; a signature state that differs between shards is named in `signature.label`.
 */
export function mergeDiagnoses(list: Diagnosis[], exitCode: 0 | 1 | 2, total: number): Diagnosis | null {
  const latest = new Map<number, Diagnosis>();
  for (const d of list) {
    if (!d.shard || d.combined) continue;
    const before = latest.get(d.shard.index);
    if (!before || (d.attempt ?? 0) > (before.attempt ?? 0) || ((d.attempt ?? 0) === (before.attempt ?? 0) && d.finishedAt > before.finishedAt)) latest.set(d.shard.index, d);
  }
  const shards = [...latest.values()].sort((a, b) => a.shard!.index - b.shard!.index);
  if (!shards.length) return null;
  const first = shards[0];
  const states = [...new Set(shards.map((d) => d.signature.label))];
  const loads = shards.map((d) => d.pageLoads);
  const group = (lists: RefusedPath[][]) => {
    const by = new Map<string, RefusedPath>();
    for (const p of lists.flat()) {
      const key = `${p.status} ${p.path}`;
      by.set(key, { ...p, count: (by.get(key)?.count ?? 0) + p.count });
    }
    return [...by.values()].sort((a, b) => b.count - a.count);
  };
  return {
    ...first,
    signature: states.length === 1 ? first.signature : { state: first.signature.state, label: `differs between shards: ${states.join("; ")}` },
    pageLoads: loads.every((n) => typeof n === "number") ? loads.reduce<number>((n, x) => n + (x ?? 0), 0) : null,
    setupErrors: shards.flatMap((d) => d.setupErrors.map((e) => `shard ${d.shard!.index}: ${e}`)),
    exitCode,
    shard: null,
    attempt: Math.max(...shards.map((d) => d.attempt ?? 0)) || null,
    refusals: {
      refused: shards.reduce((n, d) => n + d.refusals.refused, 0),
      other: shards.reduce((n, d) => n + d.refusals.other, 0),
      stopped: shards.some((d) => d.refusals.stopped),
      requests: group(shards.map((d) => d.refusals.requests)),
    },
    storeErrors: { count: shards.reduce((n, d) => n + d.storeErrors.count, 0), requests: group(shards.map((d) => d.storeErrors.requests)) },
    scenarios: shards.flatMap((d) => d.scenarios.map((s) => ({ ...s, shard: d.shard!.index }))),
    combined: true,
    shards: Array.from({ length: total }, (_, k) => ({ index: k + 1, total, exitCode: latest.get(k + 1)?.exitCode ?? null })),
  };
}
