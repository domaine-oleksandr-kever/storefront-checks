/**
 * Splits the scenarios of one run across CI jobs. The CLI lists the generated tests with
 * `playwright test --list --reporter=json`, picks this job's share here, and runs it through
 * Playwright's `--test-list`. Setup always runs; accessibility scans run in shard 1 only, which gets fewer scenarios for them.
 */
import type { Shard } from "./run-args";

export type ListedTest = { project: string; file: string; titles: string[] };

type ListSuite = { title: string; file?: string; specs?: { title: string; file: string; tests: { projectName: string }[] }[]; suites?: ListSuite[] };

/** Every test in a Playwright JSON report or listing, with its file (relative to the config) and title path. */
export function listedTests(report: { suites?: ListSuite[] }): ListedTest[] {
  const found: ListedTest[] = [];
  const walk = (suite: ListSuite, titles: string[]) => {
    const here = suite.title && suite.title !== suite.file ? [...titles, suite.title] : titles;
    // With --repeat-each a spec lists one test per repeat; the test list line selects them all, so keep one.
    for (const spec of suite.specs ?? []) for (const project of new Set(spec.tests.map((t) => t.projectName))) found.push({ project, file: spec.file, titles: [...here, spec.title] });
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const s of report.suites ?? []) walk(s, []);
  return found;
}

const SEPARATOR = " › ";
// The generated files live under each shard's own output folder, so only the part after gen/ is stable across jobs.
const sortKey = (t: ListedTest) => t.file.replace(/^.*?\/gen\//, "") + SEPARATOR + t.titles.join(SEPARATOR);

/**
 * This shard's tests. Shard 1 runs all accessibility scans, each counted as one unit of work
 * (`accessibilityUnits`, the same number in every job). The functional scenarios, sorted by feature
 * file and title, go one by one to the shard with the fewest units so far (lowest index on a tie);
 * with no scans that is plain round-robin. Throws on a title Playwright's test list cannot address.
 */
export function shardTests(tests: ListedTest[], shard: Shard, accessibilityUnits = 0): ListedTest[] {
  const functional = tests.filter((t) => t.project === "functional").sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  const seen = new Set<string>();
  for (const t of functional) {
    const key = sortKey(t);
    if (t.titles.some((title) => title.includes("›"))) throw new Error(`the scenario "${t.titles.join(" > ")}" has "›" in its name, which a shard's test list cannot hold; rename it`);
    if (seen.has(key)) throw new Error(`two scenarios are named "${t.titles.join(" > ")}" in one feature file; sharding needs unique names, so rename one`);
    seen.add(key);
  }
  const load = Array.from({ length: shard.total }, (_, i) => (i === 0 ? accessibilityUnits : 0));
  const mine = functional.filter(() => {
    const to = load.indexOf(Math.min(...load));
    load[to]++;
    return to === shard.index - 1;
  });
  return shard.index === 1 ? [...mine, ...tests.filter((t) => t.project === "accessibility")] : mine;
}

/** The lines of a file for Playwright's `--test-list`. */
export function testListLines(tests: ListedTest[]): string {
  return tests.map((t) => [`[${t.project}]`, t.file, ...t.titles].join(SEPARATOR)).join("\n") + "\n";
}

/** The folder a shard writes to when `run` has no `--out`, and the artifact name docs/ci.md gives it. */
export const shardFolder = (shard: Shard) => `shard-${shard.index}-of-${shard.total}`;
