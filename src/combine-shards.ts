/**
 * `storefront-checks combine [--in dir] [--out dir]`: merges the results of a run split with
 * `run --shard i/N` into one `summary.md` and `results.json`. A shard that left no result, or that
 * could not check, is named at the top, so a green shard never hides it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectConfig } from "./config";
import type { Shard } from "./run-args";
import { CI_FOLDER, DIAGNOSIS_FILE, findDiagnoses, mergeDiagnoses, serialise } from "./diagnosis";
import { redact } from "./crawler";
import { countsText, exitCodeOf, marker, type Outcome, type Refusals, type Row, statusLine, tableLines } from "./summary";

/** What `run` writes to results.json; the fields after `rows` exist from v0.0.11 on. */
export type RunResults = {
  exitCode: 0 | 1 | 2;
  refusals: Refusals;
  rows: Row[];
  target?: string | null;
  store?: string;
  themeId?: string;
  themeSource?: string;
  signatureLabel?: string;
  environment?: "ci" | "local";
  setupProblem?: string | null;
  notices?: string[];
  sections?: string[];
  pageLoads?: number | null;
  shard?: Shard | null;
  attempt?: number | null;
  finishedAt?: string;
  combined?: boolean;
};

export type Found = { file: string; results: RunResults };

/**
 * Every shard's results.json under `dir`, at any depth; combined output and unsharded runs are left
 * out, and so is the `ci/` folder of downloaded pull request runs unless `withCi`.
 */
export function findShardResults(dir: string, withCi = false): Found[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => (f === "results.json" || f.endsWith("/results.json")) && (withCi || !f.startsWith(`${CI_FOLDER}/`)))
    .map((f) => join(dir, f))
    .flatMap((file) => {
      try {
        const results = JSON.parse(readFileSync(file, "utf8")) as RunResults;
        return results.shard && !results.combined ? [{ file, results }] : [];
      } catch {
        return [];
      }
    });
}

const later = (a: RunResults, b: RunResults) => (a.attempt ?? 0) - (b.attempt ?? 0) || (a.finishedAt ?? "").localeCompare(b.finishedAt ?? "");

export const JOB_RESULTS = ["success", "failure", "cancelled", "skipped"] as const;
export type JobResult = (typeof JOB_RESULTS)[number];

/**
 * The shards' results merged for `target`, expecting `expected` shards. `jobResult` is CI's own
 * result for the shard jobs of this attempt (GitHub's `needs.<job>.result`); when it is not
 * "success", green results cannot make the outcome green.
 */
export function combineShards(found: Found[], expected: number, target: string | null, where: { store?: string; themeId?: string } = {}, jobResult?: JobResult): { markdown: string; exitCode: 0 | 1 | 2; results: Record<string, unknown> } {
  const mine = found.filter((f) => (f.results.target ?? null) === target);
  const latest = new Map<number, RunResults>();
  for (const { results } of mine) {
    const i = results.shard!.index;
    const before = latest.get(i);
    if (!before || later(results, before) > 0) latest.set(i, results);
  }
  const totals = [...new Set(mine.map((f) => f.results.shard!.total))];
  const total = Math.max(expected, ...totals);
  const label = (i: number) => `Shard ${i} of ${total}`;
  const maxAttempt = Math.max(0, ...mine.map((f) => f.results.attempt ?? 0));
  const top: string[] = [];
  const rows: (Row & { shard: number })[] = [];
  if (totals.some((t) => t !== expected)) {
    top.push(`> **The shards disagree on how many there are.** The config's \`parallel.jobs\` is ${expected}; the results say ${totals.join(" and ")}. Use \`storefront-checks matrix\` for the workflow's matrix, so both come from one number. Treat the run as not checked.`);
    rows.push({ shard: 0, check: "setup", scenario: "Shard count", outcome: "could not check", message: `parallel.jobs is ${expected}, the shards ran as ${totals.join(" and ")}` });
  }
  for (let i = 1; i <= total; i++) {
    if (!latest.has(i)) {
      top.push(`> **${label(i)}: no result.** It left no results.json: the job was cancelled, failed before writing results, or its artifact was not downloaded. Treat the run as not checked.`);
      rows.push({ shard: i, check: "setup", scenario: `${label(i)}`, outcome: "could not check", message: "no result: this shard left no results.json" });
    }
  }
  // Notices with the same text from several shards are shown once, naming every shard.
  const attention = new Map<string, number[]>();
  const other = new Map<string, number[]>();
  const add = (into: Map<string, number[]>, text: string, i: number) => into.set(text, [...(into.get(text) ?? []), i]);
  const ordered = [...latest.entries()].sort((a, b) => a[0] - b[0]);
  for (const [i, r] of ordered) {
    const flagged = r.exitCode === 2 || !!r.setupProblem || r.refusals.refused > 0 || r.rows.some((x) => x.outcome === "could not check");
    const notices = r.notices ?? [];
    for (const n of notices) add(flagged ? attention : other, n, i);
    if (flagged && !notices.length) add(attention, "> **Could not check:** see this shard's rows in the table.", i);
    if (maxAttempt && (r.attempt ?? 0) < maxAttempt) add(other, `This result is from attempt ${r.attempt ?? "unknown"}; the run is on attempt ${maxAttempt}, and this shard has no later result.`, i);
    for (const row of r.rows) rows.push({ ...row, shard: i });
  }
  const names = (list: number[]) => (list.length === 1 ? label(list[0]) : `Shards ${list.join(", ")} of ${total}`);
  const lead = (text: string, list: number[]) => (text.startsWith("> ") ? `> **${names(list)}:** ${text.slice(2)}` : `**${names(list)}:** ${text}`);
  if (jobResult && jobResult !== "success" && exitCodeOf(rows, [...latest.values()].some((r) => !!r.setupProblem)) === 0) {
    top.unshift(`> **The shard jobs did not all succeed (CI result: ${jobResult}), but every shard result found is green.** A job probably ended without writing a result in this attempt, and an older attempt's result stood in for it. Treat the run as not checked.`);
    rows.push({ shard: 0, check: "setup", scenario: "Shard jobs", outcome: "could not check", message: `CI reported the shard jobs as ${jobResult}` });
  }
  const notices = [...top, ...[...attention].map(([t, l]) => lead(t, l)), ...[...other].map(([t, l]) => lead(t, l))];

  rows.sort((a, b) => a.shard - b.shard);
  const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  const exitCode = exitCodeOf(rows, [...latest.values()].some((r) => !!r.setupProblem));
  const first = [...latest.values()][0];
  const loads = [...latest.values()].map((r) => r.pageLoads);
  const pageLoads = loads.length && loads.every((n) => typeof n === "number") ? loads.reduce<number>((n, x) => n + (x ?? 0), 0) : null;
  const byLabel = new Map<string, number[]>();
  for (const [i, r] of ordered) add(byLabel, r.signatureLabel ?? "unknown", i);
  const signature = byLabel.size <= 1 ? (first?.signatureLabel ?? "unknown") : `differs between shards (${[...byLabel].map(([l, list]) => `${names(list)}: ${l}`).join("; ")})`;
  const blocks = new Map<string, number[]>();
  for (const [i, r] of ordered) for (const block of sectionBlocks(r.sections ?? [])) add(blocks, block, i);
  const sections = [...blocks].flatMap(([block, list]) => [labelBlock(block, names(list)), ""]);
  const markdown = [
    marker(target),
    `### Storefront checks${target ? ` (${target})` : ""}: ${countsText(count)} · ${total} shard${total === 1 ? "" : "s"}`,
    "",
    statusLine(first?.store ?? where.store ?? "unknown", first?.themeId ?? where.themeId ?? "unknown", signature, pageLoads, first?.environment, first?.themeSource),
    "",
    ...notices.flatMap((n) => [n, ""]),
    ...tableLines(rows, (r) => (r.shard ? `${r.shard}/${total}` : "all")),
    "",
    ...sections,
  ].join("\n");
  const shards = Array.from({ length: total }, (_, k) => {
    const r = latest.get(k + 1);
    return { index: k + 1, total, attempt: r?.attempt ?? null, exitCode: r ? r.exitCode : null };
  });
  return { markdown, exitCode, results: { combined: true, exitCode, expected, jobResult: jobResult ?? null, themeId: first?.themeId ?? where.themeId ?? null, themeSource: first?.themeSource ?? null, shards, pageLoads, rows } };
}

/** A shard's lines below the table, cut into blocks: a new block starts at a `####` heading or a `<details>` line. */
export function sectionBlocks(lines: string[]): string[] {
  const blocks: string[][] = [];
  for (const line of lines) {
    if (!blocks.length || line.startsWith("#### ") || line.startsWith("<details")) blocks.push([]);
    blocks[blocks.length - 1].push(line);
  }
  return blocks.map((b) => b.join("\n").trim()).filter(Boolean);
}

/** The block with the shards it applies to in its own heading or summary line, so no heading stands empty above another. */
export function labelBlock(block: string, who: string): string {
  const [head, ...rest] = block.split("\n");
  const summary = /^<details><summary>(.*)<\/summary>$/.exec(head);
  const first = head.startsWith("#### ") ? `${head} · ${who}` : summary ? `<details><summary>${who}: ${summary[1]}</summary>` : `**${who}:** ${head}`;
  return [first, ...rest].join("\n");
}

export function combine(config: ProjectConfig, inDir: string, outDir: string, jobResult?: JobResult): number {
  const found = findShardResults(inDir);
  const { markdown, exitCode, results } = combineShards(found, config.parallelJobs, config.target, { store: new URL(config.origin).host, themeId: config.themeId }, jobResult);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(outDir, "summary.md"), markdown);
  const merged = mergeDiagnoses(findDiagnoses(inDir).map((f) => f.diagnosis).filter((d) => (d.target ?? null) === config.target), exitCode, config.parallelJobs);
  if (merged) {
    const missing = (results.rows as (Row & { shard: number })[]).filter((r) => r.check === "setup" && r.outcome === "could not check" && (r.shard === 0 || /^Shard \d+ of \d+$/.test(r.scenario))).map((r) => `${r.scenario}: ${r.message ?? ""}`);
    merged.setupErrors = [...new Set([...merged.setupErrors, ...missing])];
    // Shards redact their own files; the combined file goes through the same pass with this job's secrets.
    const secret = process.env[config.passwordEnv];
    writeFileSync(join(outDir, DIAGNOSIS_FILE), serialise(merged, (t) => redact(t, secret ? [secret] : [])));
  }
  console.log(`storefront-checks: combined ${found.length} shard result${found.length === 1 ? "" : "s"} from ${inDir} into ${join(outDir, "summary.md")}\n\n${markdown}`);
  return exitCode;
}
