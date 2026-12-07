/**
 * `storefront-checks ci --pr <n> [--wait] [--timeout <minutes>] [--workflow <name>] [--json]`:
 * finds the storefront-checks workflow run of the pull request's head commit through the `gh` CLI,
 * downloads its artifacts into `<output folder>/ci/<run id>/`, reads diagnosis.json (results.json
 * for artifacts of older versions) and prints a compact report, compared with the local result.
 * Exit codes: 0 green, 1 a scenario failed, 2 could not check, timed out or no run found.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CI_FOLDER, DIAGNOSIS_FILE, type Diagnosis, mergeDiagnoses, readDiagnosis, type ScenarioDiagnosis } from "./diagnosis";
import type { RunResults } from "./combine-shards";
import type { Row } from "./summary";

/** Name of the workflow in the docs/ci.md samples; `--workflow` picks another. */
export const DEFAULT_WORKFLOW = "Storefront checks";
export const POLL_MS = 30_000;
const MINUTE = 60_000;
const MAX_DETAILED = 5;
const MAX_SCENARIO_LINES = 60;
const SNAPSHOT_HEAD = 6;

export type GhResult = { code: number; stdout: string; stderr: string; missing?: boolean };
export type Gh = (args: string[]) => GhResult;

/** The one place that runs the GitHub CLI; tests pass their own. */
export const realGh: Gh = (args) => {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "", missing };
};

export type CiOptions = { pr: number; wait: boolean; timeoutMinutes: number; workflow: string; json: boolean };

/** Parses the arguments after `ci`; null on anything it does not know. */
export function ciArgs(args: string[]): CiOptions | null {
  const o: Partial<CiOptions> = { wait: false, timeoutMinutes: 20, workflow: DEFAULT_WORKFLOW, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const v = args[i + 1];
    if (a === "--wait") o.wait = true;
    else if (a === "--json") o.json = true;
    else if (a === "--pr" && /^\d+$/.test(v ?? "")) (o.pr = Number(v)), i++;
    else if (a === "--timeout" && /^\d+(\.\d+)?$/.test(v ?? "") && Number(v) > 0) (o.timeoutMinutes = Number(v)), i++;
    else if (a === "--workflow" && v && !v.startsWith("--")) (o.workflow = v), i++;
    else return null;
  }
  return o.pr === undefined ? null : (o as CiOptions);
}

type Run = { databaseId: number; status: string; conclusion: string; url: string; attempt: number; createdAt: string; workflowName: string };

export type Deps = {
  gh: Gh;
  /** The project's output root (`outputDir` without a target); downloads go into its `ci/` folder. */
  outRoot: string;
  /** Where the local run of the same target wrote its results. */
  localDir: string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
  cwd: string;
};

const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";

/** The latest attempt's artifact folders when artifact names end in `-attempt-N`, else every file. */
function latestAttemptFiles(dir: string, name: string): string[] {
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f === name || f.endsWith(`/${name}`));
  const attemptOf = (f: string) => Number(/-attempt-(\d+)$/.exec(f.split("/")[0])?.[1] ?? NaN);
  const attempts = files.map(attemptOf).filter((n) => !Number.isNaN(n));
  if (!attempts.length) return files.map((f) => join(dir, f));
  const max = Math.max(...attempts);
  return files.filter((f) => attemptOf(f) === max).map((f) => join(dir, f));
}

/** A diagnosis made from an older results.json, which has no theme served and no step evidence. */
export function fromResults(r: RunResults & { shard?: unknown }): Diagnosis {
  const rows = r.rows as (Row & { shard?: number })[];
  const setupErrors = [...(r.setupProblem ? [r.setupProblem] : []), ...rows.filter((x) => x.check === "setup" && x.outcome === "could not check").map((x) => `${x.scenario}: ${x.message ?? ""}`)];
  return {
    format: 0,
    packageVersion: "older (no diagnosis.json)",
    environment: r.environment ?? "ci",
    target: r.target ?? null,
    store: r.store ?? "unknown",
    themeId: r.themeId ?? "unknown",
    signature: { state: r.signatureLabel ?? "unknown", label: r.signatureLabel ?? "unknown" },
    pauses: { beforeScenarioMs: 0, beforePageMs: 0, factor: 0 },
    pageLoads: r.pageLoads ?? null,
    setupErrors,
    exitCode: r.exitCode,
    shard: (r.shard as Diagnosis["shard"]) ?? null,
    attempt: r.attempt ?? null,
    finishedAt: r.finishedAt ?? "",
    refusals: { refused: r.refusals?.refused ?? 0, other: r.refusals?.other ?? 0, stopped: r.refusals?.stopped ?? false, requests: r.refusals?.requests ?? [] },
    storeErrors: { count: 0, requests: [] },
    scenarios: rows.map((x) => ({
      check: x.check,
      scenario: x.scenario,
      outcome: x.outcome,
      ...(x.shard ? { shard: x.shard } : {}),
      themeServed: null,
      documents: x.documents ?? [],
      ...(x.step ? { step: x.step } : {}),
      ...(x.message && x.outcome !== "pass" ? { message: x.message } : {}),
      ...(x.observed ? { observed: x.observed } : {}),
      ...(x.refused?.length ? { refusals: x.refused } : {}),
      ...(x.storeErrors?.length ? { serverErrors: x.storeErrors } : {}),
      ...(x.error ? { error: x.error } : {}),
    })),
  };
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

/**
 * The run's diagnosis from a downloaded artifact folder: a combined diagnosis.json first, then the
 * shards' files merged, then one unsharded file; else the same order over results.json (`fallback`).
 */
export function readArtifacts(dir: string, target: string | null): { diagnosis: Diagnosis; fallback: boolean } | null {
  const mine = <T extends { target?: string | null }>(x: T) => (x.target ?? null) === target;
  const diags = latestAttemptFiles(dir, DIAGNOSIS_FILE).map(readDiagnosis).filter((d): d is Diagnosis => !!d && mine(d));
  const combined = diags.find((d) => d.combined);
  if (combined) return { diagnosis: combined, fallback: false };
  const shards = diags.filter((d) => d.shard);
  if (shards.length) {
    const total = Math.max(...shards.map((d) => d.shard!.total));
    const exit = shards.some((d) => d.exitCode === 1) ? 1 : shards.some((d) => d.exitCode === 2) || new Set(shards.map((d) => d.shard!.index)).size < total ? 2 : 0;
    return { diagnosis: mergeDiagnoses(shards, exit, total)!, fallback: false };
  }
  if (diags.length) return { diagnosis: diags[0], fallback: false };
  const results = latestAttemptFiles(dir, "results.json").map((f) => readJson<RunResults>(f)).filter((r): r is RunResults => !!r && Array.isArray(r.rows) && mine(r));
  const old = results.find((r) => r.combined) ?? results.find((r) => !r.shard);
  if (old) return { diagnosis: fromResults(old), fallback: true };
  if (!results.length) return null;
  const parts = results.map((r) => fromResults(r));
  const exit = parts.some((d) => d.exitCode === 1) ? 1 : parts.some((d) => d.exitCode === 2) ? 2 : 0;
  return { diagnosis: mergeDiagnoses(parts, exit, Math.max(...parts.map((d) => d.shard?.total ?? 1)))!, fallback: true };
}

/** The local result of the same target, read from its own folder only (never from `ci/`). */
export function readLocal(dir: string): Diagnosis | null {
  const file = join(dir, DIAGNOSIS_FILE);
  if (existsSync(file)) return readDiagnosis(file);
  const results = readJson<RunResults>(join(dir, "results.json"));
  return results && Array.isArray(results.rows) ? fromResults(results) : null;
}

const NON_PASSING = (s: ScenarioDiagnosis) => !["pass", "known limitation: passed", "not run"].includes(s.outcome);
/** `check: scenario`, without repeating a check name the scenario title already starts with (`accessibility: home`). */
export const checkLabel = (check: string, scenario: string) => (scenario.startsWith(`${check}: `) ? scenario : `${check}: ${scenario}`);

// A local --repeat-each run names its rows "<scenario> (run 1)", "(run 2)"; they pair with the CI row by name.
const key = (s: ScenarioDiagnosis) => `${s.check}\u0000${s.scenario.replace(/ \(run \d+\)$/, "")}`;
// Results before 0.0.14 kept query names in the path; compare paths alone.
const docLine = (s: ScenarioDiagnosis) => s.documents.map((d) => `${d.status} ${d.path.split("?")[0]}`);
const refusalText = (list: ScenarioDiagnosis["refusals"]) => (list?.length ? list.map((r) => `${r.status} ${r.path} ×${r.count}`).join(", ") : "none");

/** The differences between the local and the CI result of one scenario, plus the run-level ones. */
export function differences(ci: Diagnosis, local: Diagnosis, s: ScenarioDiagnosis): string[] {
  const l = local.scenarios.find((x) => key(x) === key(s));
  if (!l) return ["this scenario is not in the local result"];
  const out: string[] = [];
  if (l.outcome !== s.outcome) out.push(`outcome: local ${l.outcome}, CI ${s.outcome}`);
  if ((l.themeServed ?? null) !== (s.themeServed ?? null)) out.push(`theme served: local ${l.themeServed ?? "unknown"}, CI ${s.themeServed ?? "unknown"}`);
  const ld = docLine(l);
  const cd = docLine(s);
  const onlyCi = cd.filter((x) => !ld.includes(x));
  const onlyLocal = ld.filter((x) => !cd.includes(x));
  if (onlyCi.length || onlyLocal.length) out.push(`document status: local ${onlyLocal.join(", ") || "-"}; CI ${onlyCi.join(", ") || "-"}`);
  if (refusalText(l.refusals) !== refusalText(s.refusals)) out.push(`refusals: local ${refusalText(l.refusals)}; CI ${refusalText(s.refusals)}`);
  if ((l.step ?? "") !== (s.step ?? "")) out.push(`first differing step: CI failed at "${s.step ?? "(no step)"}"; local ${l.step ? `failed at "${l.step}"` : "passed every step"}`);
  return out;
}

/** Run-level differences: environment, signature state, theme under test and where each came from. */
export function runDifferences(ci: Diagnosis, local: Diagnosis): string[] {
  const out: string[] = [];
  if (ci.environment !== local.environment) out.push(`environment: local "${local.environment}", CI "${ci.environment}"`);
  if (ci.signature.state !== local.signature.state) out.push(`signature state: local "${local.signature.state}", CI "${ci.signature.state}"`);
  const from = (d: Diagnosis) => `${d.themeId}${d.themeSource ? ` (${d.themeSource})` : ""}`;
  if (ci.themeId !== local.themeId) out.push(`theme under test: local ${from(local)}, CI ${from(ci)}`);
  return out;
}

const BLOCKED = (status: number | string) => status === 403 || status === 429 || status === "challenge";

/** One hint from fixed rules, in this order: setup error, store refusals, theme, document 5xx, data or timing, none. */
export function hint(ci: Diagnosis, local: Diagnosis | null): string {
  const failing = ci.scenarios.filter(NON_PASSING);
  if (ci.exitCode === 0) return "nothing to explain: CI is green";
  if (ci.setupErrors.length) return `setup error: ${ci.setupErrors[0].slice(0, 200)}`;
  const challenged = ci.refusals.requests.some((r) => r.status === "challenge") || failing.some((s) => s.refusals?.some((r) => r.status === "challenge"));
  const refusedDependent = ci.refusals.refused > 0 || failing.some((s) => s.outcome === "could not check" && s.refusals?.some((r) => BLOCKED(r.status)));
  if (challenged || refusedDependent) return "the store blocked the runner";
  for (const s of failing) {
    const l = local?.scenarios.find((x) => key(x) === key(s));
    const served = s.themeServed;
    if (served && (served !== ci.themeId || (l?.themeServed && l.themeServed !== served))) return `CI saw a different theme (served ${served}, under test ${ci.themeId}${l?.themeServed ? `, local ${l.themeServed}` : ""})`;
  }
  for (const s of failing) {
    const doc = s.documents.find((d) => d.status >= 500);
    if (doc) return `store or platform error on ${doc.path}`;
  }
  for (const s of failing) {
    const l = local?.scenarios.find((x) => key(x) === key(s));
    if (l && docLine(l).map((x) => x.split(" ")[0]).join() === docLine(s).map((x) => x.split(" ")[0]).join() && (l.themeServed ?? null) === (s.themeServed ?? null)) return "data or timing — compare the observed values";
  }
  return "no automatic hint";
}

export type Report = {
  pr: number;
  run: { id: number; url: string; attempt: number; conclusion: string };
  outcome: "green" | "failed" | "could not check";
  exitCode: 0 | 1 | 2;
  diagnosisFile: string;
  fallback: boolean;
  ci: Pick<Diagnosis, "packageVersion" | "environment" | "store" | "themeId" | "themeSource" | "signature" | "pageLoads" | "setupErrors" | "refusals" | "storeErrors">;
  scenarios: { check: string; scenario: string; outcome: string; shard?: number }[];
  failures: (Omit<ScenarioDiagnosis, "snapshot"> & { snapshotFile?: string; snapshotHead?: string[]; localVsCi?: string[] })[];
  localFile: string | null;
  /** When the local result was written and how old it was at report time, e.g. "2026-12-07 09:40 UTC, 25 min old". */
  localWritten: string | null;
  localVsCiRun: string[];
  hint: string;
};

/** The report's content; writes each snapshot to a file next to the downloads. */
export function buildReport(pr: number, run: Run, dir: string, diagnosis: Diagnosis, fallback: boolean, local: Diagnosis | null, localFile: string | null, cwd: string, localWritten: string | null = null): Report {
  const rel = (p: string) => relative(cwd, p) || ".";
  const failing = diagnosis.scenarios.filter(NON_PASSING);
  const snapDir = join(dir, "snapshots");
  const failures = failing.map((s, i) => {
    const { snapshot, ...rest } = s;
    const extra: Report["failures"][number] = { ...rest };
    if (snapshot) {
      mkdirSync(snapDir, { recursive: true });
      const file = join(snapDir, `${i + 1}-${s.scenario.replace(/\W+/g, "-").slice(0, 60)}.txt`);
      writeFileSync(file, snapshot);
      extra.snapshotFile = rel(file);
      extra.snapshotHead = snapshot.split("\n").filter((l) => l.trim() && !/^#|^```/.test(l)).slice(0, SNAPSHOT_HEAD);
    }
    if (local) extra.localVsCi = differences(diagnosis, local, s);
    return extra;
  });
  let exitCode: 0 | 1 | 2 = diagnosis.exitCode;
  if (exitCode === 0 && run.conclusion !== "success") exitCode = 2;
  const { packageVersion, environment, store, themeId, themeSource, signature, pageLoads, setupErrors, refusals, storeErrors } = diagnosis;
  return {
    pr,
    run: { id: run.databaseId, url: run.url, attempt: run.attempt, conclusion: run.conclusion },
    outcome: exitCode === 0 ? "green" : exitCode === 1 ? "failed" : "could not check",
    exitCode,
    diagnosisFile: rel(dir),
    fallback,
    ci: { packageVersion, environment, store, themeId, themeSource, signature, pageLoads, setupErrors, refusals, storeErrors },
    scenarios: diagnosis.scenarios.map(({ check, scenario, outcome, shard }) => ({ check, scenario, outcome, ...(shard ? { shard } : {}) })),
    failures,
    localFile: localFile ? rel(localFile) : null,
    localWritten: localFile ? localWritten : null,
    localVsCiRun: local ? runDifferences(diagnosis, local) : [],
    hint: hint(diagnosis, local),
  };
}

/** "2026-12-07 09:40 UTC, 25 min old"; the age is left out when the clock disagrees. */
export function written(at: string, now: number): string {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return at;
  const stamp = `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const minutes = Math.floor((now - t) / MINUTE);
  if (minutes < 0) return stamp;
  return `${stamp}, ${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`} old`;
}

const clip = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The plain-text report: outcome and link, one line per scenario, evidence per failure, local differences, one hint. */
export function renderReport(r: Report): string[] {
  const out = [`storefront-checks ci: PR #${r.pr}: ${r.outcome.toUpperCase()} (run ${r.run.id}, attempt ${r.run.attempt}, conclusion ${r.run.conclusion || "none"})`, `Run: ${r.run.url}`];
  out.push(`CI: package ${r.ci.packageVersion} · ${r.ci.environment} · store ${r.ci.store} · theme ${r.ci.themeId} under test${r.ci.themeSource ? ` (${r.ci.themeSource})` : ""} · signature: ${r.ci.signature.label} · page loads ${r.ci.pageLoads ?? "unknown"}`);
  out.push(`Evidence: ${r.diagnosisFile}/ (downloaded artifacts; diagnosis.json inside)`);
  if (r.fallback) out.push("Note: this artifact has no diagnosis.json (package older than 0.0.13); read results.json instead, so theme served, failed requests, console errors and snapshots are missing.");
  if (r.exitCode === 2 && r.run.conclusion !== "success" && !r.failures.length) out.push(`Note: the workflow concluded "${r.run.conclusion}" although every scenario result is green; treat the run as not checked.`);
  for (const e of r.ci.setupErrors) out.push(`Setup error: ${clip(e)}`);
  if (r.ci.refusals.refused || r.ci.refusals.other) out.push(`Refusals (run): ${r.ci.refusals.refused} the checks depend on, ${r.ci.refusals.other} other; ${refusalText(r.ci.refusals.requests)}${r.ci.refusals.stopped ? "; the run stopped" : ""}`);
  if (r.ci.storeErrors.count) out.push(`Server errors (run): ${r.ci.storeErrors.count}; ${refusalText(r.ci.storeErrors.requests)}`);
  out.push("", `Scenarios (${r.scenarios.length}):`);
  const ordered = [...r.scenarios.filter((s) => s.outcome !== "pass"), ...r.scenarios.filter((s) => s.outcome === "pass")];
  for (const s of ordered.slice(0, MAX_SCENARIO_LINES)) out.push(`  ${s.outcome.padEnd(16)} ${clip(checkLabel(s.check, s.scenario), 140)}${s.shard ? ` [shard ${s.shard}]` : ""}`);
  if (ordered.length > MAX_SCENARIO_LINES) out.push(`  … and ${ordered.length - MAX_SCENARIO_LINES} more passed (see diagnosis.json)`);
  if (!r.localFile) out.push("", "Local vs CI: no local result in the output folder to compare with.");
  else out.push("", `Local vs CI: compared with ${r.localFile}${r.localWritten ? `, written ${r.localWritten}` : ""}; ${r.localVsCiRun.length ? "run differences:" : "no run difference"}`, ...r.localVsCiRun.map((l) => `  ${l}`));
  for (const f of r.failures.slice(0, MAX_DETAILED)) {
    out.push("", `${f.outcome.toUpperCase()}: ${checkLabel(f.check, f.scenario)}${f.shard ? ` [shard ${f.shard}]` : ""}`);
    if (f.step) out.push(`  Step: ${f.step}`);
    if (f.message) out.push(`  Message: ${clip(f.message)}`);
    const expectation = [f.expected ? `Expected: ${f.expected}` : "", f.received ? `Received: ${f.received}` : ""].filter(Boolean).join(" · ");
    if (expectation) out.push(`  ${expectation}`);
    if (f.observed) out.push(`  Observed: ${clip(Object.entries(f.observed).map(([k, v]) => `${k}=${v}`).join(", "))}`);
    out.push(`  Documents: ${f.documents.length ? f.documents.map((d) => `${d.status} ${d.path}`).join(", ") : "none recorded"}`);
    out.push(`  Theme served: ${f.themeServed ?? "unknown"} (under test ${r.ci.themeId})`);
    out.push(`  Refusals: ${refusalText(f.refusals)} · Server errors: ${refusalText(f.serverErrors)}`);
    if (f.failedRequests?.length) out.push(`  Failed requests (${f.failedRequests.length}): ${clip(f.failedRequests.map((q) => `${q.status ?? q.failure} ${q.method} ${q.path}`).join("; "), 400)}`);
    if (f.consoleErrors?.length) out.push(`  Console errors (${f.consoleErrors.length}):`, ...f.consoleErrors.slice(0, 3).map((c) => `    ${clip(c, 160)}`), ...(f.consoleErrors.length > 3 ? [`    … ${f.consoleErrors.length - 3} more in diagnosis.json`] : []));
    if (f.snapshotFile) out.push(`  Snapshot: ${f.snapshotFile}`, ...(f.snapshotHead ?? []).map((l) => `    ${clip(l, 120)}`));
    if (f.localVsCi) out.push(f.localVsCi.length ? "  Local vs CI:" : "  Local vs CI: no difference in outcome, theme, documents, refusals or step", ...f.localVsCi.map((l) => `    ${l}`));
  }
  if (r.failures.length > MAX_DETAILED) out.push("", `… and ${r.failures.length - MAX_DETAILED} more non-passing scenarios; their evidence is in diagnosis.json.`);
  if (r.outcome !== "green") out.push("", `Hint (rule-based, verify): ${r.hint}`);
  return out;
}

/** Runs the command; every way it can fail to check prints one line and returns 2. */
export async function ci(o: CiOptions, target: string | null, deps: Deps): Promise<number> {
  const { gh, log } = deps;
  const fail = (line: string) => {
    log(`storefront-checks ci: ${line}`);
    return 2;
  };
  const version = gh(["--version"]);
  if (version.missing) return fail("the GitHub CLI (gh) is not installed; install it from https://cli.github.com and run `gh auth login`");
  if (gh(["auth", "status", "--active"]).code !== 0) return fail("gh is not logged in; run `gh auth login`");
  const pr = gh(["pr", "view", String(o.pr), "--json", "number,headRefOid,url"]);
  if (pr.code !== 0) return fail(`pull request #${o.pr} not found (${firstLine(pr.stderr) || "gh pr view failed"})`);
  const { headRefOid: sha } = JSON.parse(pr.stdout) as { headRefOid: string };
  const started = deps.now();
  let lastProgress = started;
  let run: Run | undefined;
  for (;;) {
    const list = gh(["run", "list", "--commit", sha, "--workflow", o.workflow, "--limit", "20", "--json", "databaseId,status,conclusion,url,attempt,createdAt,workflowName"]);
    if (list.code !== 0) return fail(`could not list the runs of workflow "${o.workflow}" (${firstLine(list.stderr)}); name the workflow with --workflow`);
    run = (JSON.parse(list.stdout || "[]") as Run[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (run?.status === "completed") break;
    if (!o.wait) return fail(run ? `run ${run.url} is ${run.status}; add --wait to wait for it` : `no run of workflow "${o.workflow}" for the head commit ${sha.slice(0, 7)} of #${o.pr}`);
    const elapsed = deps.now() - started;
    if (elapsed >= o.timeoutMinutes * MINUTE) return fail(`timed out after ${o.timeoutMinutes} min${run ? `; run: ${run.url}` : `; no run of workflow "${o.workflow}" has started for ${sha.slice(0, 7)}`}`);
    if (deps.now() - lastProgress >= MINUTE) {
      lastProgress = deps.now();
      log(`storefront-checks ci: waiting for ${run ? `run ${run.url} (${run.status})` : `a run of "${o.workflow}" to start`}, ${Math.round(elapsed / MINUTE)} min so far`);
    }
    await deps.sleep(Math.min(POLL_MS, o.timeoutMinutes * MINUTE - elapsed));
  }
  const dir = join(deps.outRoot, CI_FOLDER, String(run.databaseId));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const download = gh(["run", "download", String(run.databaseId), "--dir", dir]);
  if (download.code !== 0) return fail(`could not download the artifacts of run ${run.url} (${firstLine(download.stderr)})`);
  const found = readArtifacts(dir, target);
  if (!found) return fail(`run ${run.url} has no diagnosis.json or results.json in its artifacts; check the workflow's upload step`);
  const local = readLocal(deps.localDir);
  const localFile = local ? (existsSync(join(deps.localDir, DIAGNOSIS_FILE)) ? join(deps.localDir, DIAGNOSIS_FILE) : join(deps.localDir, "results.json")) : null;
  const report = buildReport(o.pr, run, dir, found.diagnosis, found.fallback, local, localFile, deps.cwd, localFile ? written(local?.finishedAt || statSync(localFile).mtime.toISOString(), deps.now()) : null);
  if (o.json) log(JSON.stringify(report, null, 2));
  else for (const line of renderReport(report)) log(line);
  return report.exitCode;
}
