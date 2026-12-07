#!/usr/bin/env node
/**
 * storefront-checks run [--target t] [--out dir] [--shard i/N] [--keep-session] [playwright args]   generate the Gherkin tests, run them (this job's share with --shard), write results.json + summary.md
 * storefront-checks matrix                       print the GitHub Actions matrix for `parallel.jobs`, e.g. {"shard":[1,2,3]}
 * storefront-checks combine [--in dir] [--out dir] [--job-result r]  merge the shards' results into one summary.md + results.json
 * storefront-checks config                       print every config key with its effective value, default and meaning
 * storefront-checks steps                        print every step phrase, read from the compiled step files
 * storefront-checks snapshot <page> [...]        print discovery facts and an ARIA snapshot of one storefront page
 * storefront-checks comment --pr <n> [--target t] [--file f]...  post or update the pull request comment with one or several summary.md files
 * storefront-checks ci --pr <n> [--wait] [--timeout m] [--workflow name] [--json]  read the pull request's storefront-checks run (via gh) and explain a red one, compared with the local result
 * storefront-checks status <page or /path>... [--out dir]  open each page once and print how the store answered it
 * storefront-checks clean [--target t]           print the logged page opens, delete the saved session, traces, walkthrough and that log, and list what is kept
 * storefront-checks budget [--reset]             page opens in the last 10 minutes and in this work session
 * run --show [--slow ms]: a visible browser, local only; it (and any run with --walkthrough) writes walkthrough/walkthrough.html, which other runs leave in place
 * storefront-checks install-browser [args]       install the Chromium build that this package's Playwright expects
 * storefront-checks password [--check|--set|--clear]  say whether the store password is set; --set saves it from a hidden terminal prompt
 * storefront-checks theme [--show [--json]|--set <id>|--use-config|--use-published|--name [<id>...]]  which theme a local run checks, and the QA engineer's choice
 * storefront-checks skill [--check|--install]   compare the repository's .claude/skills/storefront-scenario/ with this package's skill, or replace it
 *
 * Exit codes for `run`: 0 every check passed, 1 at least one failed (or a @pending scenario passed),
 * 2 something could not be checked. A @known-limitation scenario never changes the exit code.
 * `ci` uses the same codes: 0 green, 1 a scenario failed, 2 could not check, timed out or no run found.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, MAX_JOBS, OUT_ENV, parallelJobs, type ProjectConfig, rawConfig, TARGET_ENV } from "./config";
import { redact, shapeLines, signatureBlocksRun, signatureLabel, signatureSecrets, signatureStatus, signatureStopReason } from "./crawler";
import { NOT_RETRIED_ANNOTATION, NOT_RETRIED_TEXT } from "./blocks";
import { marker, pausesLine, statusLine, type Summary, summarize, unsignedRunNote } from "./summary";
import { listSteps } from "./steps-list";
import { KEEP_SESSION_ENV, pageLoadLogSize, pageLoadsSince } from "./session";
import { accessibilityWanted, parallelArg, repeatCount, type Shard, SHOW_ENV, SKIP_ACCESSIBILITY_ENV, SLOW_ENV, takeShard, takeWatch, versionMismatch, WALKTHROUGH_ENV } from "./run-args";
import { runEnvironment } from "./environment";
import { staleOutputs, WALKTHROUGH_DIR, writeWalkthrough } from "./walkthrough";
import { budgetLines, markActivity, touchSession } from "./budget";
import { listedTests, shardFolder, shardTests, testListLines } from "./shard";
import type { SnapshotOptions } from "./snapshot";
import { JOB_RESULTS, type JobResult } from "./combine-shards";
import { applyStoredPassword } from "./password";
import { buildDiagnosis, writeDiagnosis } from "./diagnosis";
import { themeLine } from "./theme";

const playwrightCli = require.resolve("@playwright/test/cli");
const bddgenCli = join(dirname(require.resolve("playwright-bdd/package.json")), "dist/cli/index.js");
const configFile = join(__dirname, "playwright.config.js");

function node(args: string[]): number {
  return spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1;
}

/** Runs node with its output passed through `redact` line by line, so no secret reaches the console or a log of it. */
function nodeRedacted(args: string[], secrets: string[]): Promise<number> {
  if (!secrets.length) return Promise.resolve(node(args));
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { stdio: ["inherit", "pipe", "pipe"] });
    const pass = (from: NodeJS.ReadableStream, to: NodeJS.WriteStream) => {
      let rest = "";
      from.setEncoding("utf8");
      from.on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop() ?? "";
        if (lines.length) to.write(redact(lines.join("\n") + "\n", secrets));
      });
      from.on("end", () => rest && to.write(redact(rest, secrets)));
    };
    pass(child.stdout, process.stdout);
    pass(child.stderr, process.stderr);
    child.on("close", (code) => done(code ?? 1));
  });
}

/** Takes `--target <name>` out of the arguments and passes it on to every child process through TARGET_ENV. */
function takeTarget(args: string[]): string[] | null {
  const i = args.indexOf("--target");
  if (i === -1) return args;
  const name = args[i + 1];
  if (!name || name.startsWith("--")) return null;
  process.env[TARGET_ENV] = name;
  return [...args.slice(0, i), ...args.slice(i + 2)];
}

/** Warns when the project's package.json pins another tag than the installed package; silent when either file cannot be read. */
function warnVersionMismatch(): void {
  try {
    const own = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string };
    const project = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const warning = versionMismatch(project.dependencies?.["storefront-checks"] ?? project.devDependencies?.["storefront-checks"], own.version);
    if (warning) console.warn(warning);
  } catch {
    // No project package.json, or not valid JSON.
  }
}

/** Takes `--keep-session` out of the arguments and passes it on to the Playwright process. */
function takeKeepSession(args: string[]): { keep: boolean; rest: string[] } {
  const keep = args.includes("--keep-session");
  if (keep) process.env[KEEP_SESSION_ENV] = "1";
  return { keep, rest: args.filter((a) => a !== "--keep-session") };
}

/** Takes `--out <dir>` out of the arguments and passes it on through OUT_ENV; null when the directory is missing. */
function takeOut(args: string[]): string[] | null {
  const i = args.indexOf("--out");
  if (i === -1) return args;
  const dir = args[i + 1];
  if (!dir || dir.startsWith("--")) return null;
  process.env[OUT_ENV] = dir;
  return [...args.slice(0, i), ...args.slice(i + 2)];
}

type ReportResult = { annotations?: { type: string }[]; attachments?: { name: string; path?: string }[] };
type ReportSuite = { specs?: { tests: { results: ReportResult[] }[] }[]; suites?: ReportSuite[] };

/** The error-context.md files of attempts that opened no page because they only repeat the first attempt's error. */
function notRetriedContexts(reportFile: string): string[] {
  if (!existsSync(reportFile)) return [];
  const found: string[] = [];
  const walk = (s: ReportSuite) => {
    for (const spec of s.specs ?? [])
      for (const t of spec.tests)
        for (const r of t.results)
          if (r.annotations?.some((a) => a.type === NOT_RETRIED_ANNOTATION)) found.push(...(r.attachments ?? []).filter((a) => a.name === "error-context" && a.path).map((a) => a.path!));
    for (const c of s.suites ?? []) walk(c);
  };
  for (const s of (JSON.parse(readFileSync(reportFile, "utf8")) as { suites?: ReportSuite[] }).suites ?? []) walk(s);
  return found;
}

async function run(args: string[]): Promise<number> {
  const withoutOut = takeOut(args);
  if (!withoutOut) {
    console.error(USAGE);
    return 2;
  }
  const { shard, rest: withoutShard, error: shardError } = takeShard(withoutOut, MAX_JOBS);
  if (shardError) {
    console.error(`storefront-checks: ${shardError}`);
    return 2;
  }
  const { keep, rest: withoutKeep } = takeKeepSession(withoutShard);
  const { watch, rest: extra, error: watchError } = takeWatch(withoutKeep, runEnvironment());
  if (watchError) {
    console.error(`storefront-checks: ${watchError}`);
    return 2;
  }
  warnVersionMismatch();
  const parallel = parallelArg(extra);
  if (parallel) {
    console.error(`storefront-checks: ${parallel} is not allowed; checks always run one browser at a time against one store.`);
    return 2;
  }
  if (repeatCount(extra) > 1) console.warn(`storefront-checks: --repeat-each ${repeatCount(extra)} multiplies the load on the store by ${repeatCount(extra)}.`);
  if (!accessibilityWanted(extra) || (shard && shard.index !== 1)) process.env[SKIP_ACCESSIBILITY_ENV] = "1";
  let config = loadConfig();
  applyStoredPassword(config);
  if (shard) {
    // Each shard keeps its own results, so the artifacts of several jobs never overwrite each other.
    if (!process.env[OUT_ENV]) {
      process.env[OUT_ENV] = join(config.outputDir, shardFolder(shard));
      config = loadConfig();
    }
    if (shard.total !== config.parallelJobs) console.warn(`storefront-checks: --shard ${shard.index}/${shard.total}, but "parallel.jobs" is ${config.parallelJobs}; build the workflow matrix with \`storefront-checks matrix\` so both come from one number.`);
  }
  if (config.crawlerSignature && extra.some((a) => a === "--trace" || a.startsWith("--trace="))) {
    console.error("storefront-checks: --trace is not allowed while a crawler signature is in use; traces record request headers, which hold the signature.");
    return 2;
  }
  mkdirSync(config.outputDir, { recursive: true });
  for (const f of staleOutputs(readdirSync(config.outputDir), watch.walkthrough)) rmSync(join(config.outputDir, f), { recursive: true, force: true });
  const signature = signatureStatus(config.crawlerSignature, process.env, Date.now(), config.unsigned);
  if (signature.shape && config.crawlerSignature) for (const line of shapeLines(signature.shape, config.crawlerSignature)) console.log(`storefront-checks: signature shape: ${line}`);
  console.log(`storefront-checks: ${config.environment === "ci" ? "CI run" : "local run"}; crawler signature: ${signatureLabel(signature)}.`);
  console.log(`storefront-checks: ${themeLine(config)}`);
  const unsignedNote = unsignedRunNote(config.unsigned);
  if (unsignedNote) console.log(`storefront-checks: ${unsignedNote}`);
  if (signature.transport === "browser") console.log("storefront-checks: signed by the browser (experimental): Chromium keeps the added headers on redirect hops, to any host.");
  // An expired or incomplete signature opens no page, but the summary is still written so the PR comment is updated.
  const secret = process.env[config.passwordEnv];
  const secrets = [...(secret ? [secret] : []), ...signatureSecrets(config.crawlerSignature)];
  if (signatureBlocksRun(signature)) {
    console.error(`storefront-checks: could not check: ${signatureStopReason(signature)}`);
    return writeResults(config, summarize(config, null, [], Date.now(), signature), shard, secrets);
  }
  console.log(`storefront-checks: ${pausesLine(config)}`);
  if (config.visual) console.warn("storefront-checks: visual checks are not implemented yet; the switch is ignored.");
  if (watch.walkthrough && config.environment === "ci" && config.crawlerSignature) {
    console.log("storefront-checks: no walkthrough: a CI run with a crawler signature takes no screenshots.");
    watch.walkthrough = false;
  }
  if (watch.show) {
    const { headedProblem } = await import("./show");
    const problem = await headedProblem();
    if (problem) {
      console.log(`storefront-checks: no screen for a visible browser here (${problem}); running without one, so read the walkthrough instead.`);
      watch.show = false;
    } else {
      console.log("storefront-checks: accessibility scans are skipped while the browser is shown.");
      process.env[SKIP_ACCESSIBILITY_ENV] = "1";
      console.log("storefront-checks: A browser window opens. Watch it; do not click in it.");
      process.env[SHOW_ENV] = "1";
      process.env[SLOW_ENV] = String(watch.slowMs);
    }
  }
  if (watch.walkthrough) process.env[WALKTHROUGH_ENV] = "1";

  if (config.functional && node([bddgenCli, "test", "--config", configFile]) !== 0) {
    console.error("storefront-checks: could not generate tests from the feature files (see above).");
    return 2;
  }
  if (shard) {
    const share = shareOf(shard, config, extra);
    if (typeof share === "number") return share;
    if (share === null) return writeResults(config, emptyShard(config, shard, signature), shard, secrets);
    if (share) extra.push("--test-list", share);
  }
  const logSize = pageLoadLogSize(config.outputDir);
  await nodeRedacted([playwrightCli, "test", "--config", configFile, ...extra], secrets);

  const reportFile = join(config.outputDir, "report.json");
  // error-context.md records typed field values, so a failed unlock could otherwise carry the password into a CI artifact.
  const results = join(config.outputDir, "test-results");
  const contexts = existsSync(results) ? readdirSync(results, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("error-context.md")).map((f) => join(results, f)) : [];
  if (secrets.length) for (const f of [reportFile, ...contexts]) if (existsSync(f)) writeFileSync(f, redact(readFileSync(f, "utf8"), secrets));
  // A retry that only repeats the first error opened no page; its page state is not a second visit to the store.
  for (const f of notRetriedContexts(reportFile)) if (existsSync(f)) writeFileSync(f, `# ${NOT_RETRIED_TEXT}\n\nThis attempt opened no page. It repeats the first attempt's error; see that attempt's error-context.md.\n`);

  const summary = summarize(config, reportFile, secrets, Date.now(), signature, pageLoadsSince(config.outputDir, logSize));
  // The saved session holds the unlocked storefront cookie; unless kept for local discovery, it must not outlive the run.
  if (!keep) rmSync(join(config.outputDir, "auth.json"), { force: true });
  const walkthrough = watch.walkthrough ? writeWalkthrough(config.outputDir, `Storefront checks walkthrough${config.target ? ` (${config.target})` : ""}`, (text) => redact(text, secrets)) : null;
  const code = writeResults(config, summary, shard, secrets);
  if (walkthrough) {
    console.log(`storefront-checks: walkthrough (each step with its screenshot): ${pathToFileURL(walkthrough).href}`);
    console.log(`storefront-checks: walkthrough file: ${resolve(walkthrough)}`);
  }
  return code;
}

/**
 * This shard's test list file; null when no scenario falls to it; undefined when the run has no
 * check at all, so the normal "no checks ran" result follows; an exit code when the tests could not
 * be listed. Listing loads the generated tests only; it opens no page.
 */
function shareOf(shard: Shard, config: ProjectConfig, extra: string[]): string | null | number | undefined {
  const listed = spawnSync(process.execPath, [playwrightCli, "test", "--config", configFile, "--list", "--reporter=json", ...extra], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let mine;
  try {
    if (listed.status !== 0) throw new Error(`listing the tests exited with ${listed.status}`);
    const all = listedTests(JSON.parse(listed.stdout) as Parameters<typeof listedTests>[0]);
    if (!all.some((t) => t.project === "functional" || t.project === "accessibility")) return undefined;
    // Counted from the config, not the listing: shards other than 1 list no scans, yet must split alike.
    mine = shardTests(all, shard, config.accessibility && accessibilityWanted(extra) ? config.accessibility.pages.length : 0);
  } catch (e) {
    console.error(`storefront-checks: could not split the scenarios for --shard ${shard.index}/${shard.total}: ${e instanceof Error ? e.message : String(e)}`);
    if (listed.stderr) console.error(listed.stderr.slice(0, 2000));
    return 2;
  }
  if (!mine.length) return null;
  const file = join(config.outputDir, "shard-tests.txt");
  writeFileSync(file, testListLines(mine));
  console.log(`storefront-checks: shard ${shard.index} of ${shard.total} runs ${mine.filter((t) => t.project === "functional").length} scenario(s)${shard.index === 1 && mine.some((t) => t.project === "accessibility") ? " and the accessibility scans" : ""}; the list is in ${file}`);
  return file;
}

/** The green result of a shard that got no scenario because there are fewer scenarios than shards. */
function emptyShard(config: ProjectConfig, shard: Shard, signature: ReturnType<typeof signatureStatus>): Summary {
  const note = `No scenario fell to shard ${shard.index} of ${shard.total}: there are fewer scenarios than shards, so this job opened no page. Lower \`parallel.jobs\`.`;
  const summary = summarize(config, null, [], Date.now(), signature);
  const markdown = [marker(config.target), `### Storefront checks${config.target ? ` (${config.target})` : ""}: shard ${shard.index} of ${shard.total} had nothing to run`, "", statusLine(new URL(config.origin).host, config.themeId, summary.signatureLabel, 0, config.environment, config.themeSource), "", note, ""].join("\n");
  return { ...summary, rows: [], exitCode: 0, markdown, notices: [note], sections: [], setupProblem: null, pageLoads: 0 };
}

function writeResults(config: ProjectConfig, summary: Summary, shard: Shard | null, secrets: string[]): number {
  const { exitCode, markdown, refusals, storeErrors, signature, signatureLabel, setupProblem, notices, sections, pageLoads } = summary;
  const attempt = Number(process.env.GITHUB_RUN_ATTEMPT) || null;
  const rows = summary.rows.map(({ evidence: _evidence, ...row }) => row);
  mkdirSync(config.outputDir, { recursive: true });
  writeDiagnosis(config.outputDir, buildDiagnosis(config, summary, shard, attempt), (text) => redact(text, secrets));
  const results = { exitCode, environment: config.environment, signature, refusals, storeErrors, rows, target: config.target, store: new URL(config.origin).host, themeId: config.themeId, themeSource: config.themeSource, signatureLabel, setupProblem, notices, sections, pageLoads, shard, attempt, finishedAt: new Date().toISOString() };
  writeFileSync(join(config.outputDir, "results.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(config.outputDir, "summary.md"), markdown);
  console.log(`\n${markdown}`);
  return exitCode;
}

function clean(): number {
  const { outputDir } = loadConfig();
  const loads = pageLoadsSince(outputDir);
  if (loads !== null) console.log(`storefront-checks: ${loads} page loads logged in page-loads.jsonl since this work session started`);
  for (const f of ["auth.json", "test-results", "page-loads.jsonl", "blocks", WALKTHROUGH_DIR]) rmSync(join(outputDir, f), { recursive: true, force: true });
  console.log(`storefront-checks: deleted the saved session (auth.json), traces (test-results/), the walkthrough (walkthrough/) and page-loads.jsonl in ${outputDir}`);
  const kept = existsSync(outputDir) ? readdirSync(outputDir).sort() : [];
  console.log(`storefront-checks: kept ${kept.length ? kept.join(", ") : "nothing"}; the next run overwrites them`);
  return 0;
}

const USAGE = `usage (--target <name> picks one of the config's targets; required when it defines several):
  storefront-checks run [--target t] [--out dir] [--shard i/N] [--keep-session] [--show [--slow <ms, 0-3000, default 1000>]] [--walkthrough] [playwright args, e.g. --grep "<scenario>", --repeat-each 3]
    (--show: a visible browser, local only; --show or --walkthrough writes walkthrough/walkthrough.html, other runs leave the last one in place)
    (with --grep, accessibility scans run only when the pattern contains the word "accessibility")
  storefront-checks steps
  storefront-checks snapshot <page name or /path> [--target t] [--out file] [--within css] [--click "<element name or role:name>"]... [--headed] [--keep-session]
  storefront-checks comment --pr <number> [--target t] [--file summary.md]...
  storefront-checks ci --pr <number> [--target t] [--wait] [--timeout <minutes, default 20>] [--workflow "<name>", default "Storefront checks"] [--json]
  storefront-checks status <page name or /path>... [--target t] [--out dir]   (at most 12 pages)
  storefront-checks clean [--target t]
  storefront-checks budget [--reset] [--target t]   (page opens in the last 10 minutes and this work session)
  storefront-checks matrix
  storefront-checks combine [--target t] [--in dir] [--out dir] [--job-result success|failure|cancelled|skipped]   (dirs default to the output folder)
  storefront-checks config [--target t]
  storefront-checks install-browser [--with-deps]
  storefront-checks password [--check | --set | --clear] [--target t]   (--set only in a real terminal, typed by a person)
  storefront-checks theme [--show [--json] | --set <id> | --use-config | --use-published | --name [<id>...]] [--target t]   (--use-published and --name open the store)
  storefront-checks branch [--show]   (read-only: current and default branch, main-line or not, where the config is, open pull requests from this branch)
  storefront-checks skill [--check | --install]   (the Claude Code skill in <repo root>/.claude/skills/storefront-scenario/; --check is the default)`;

function parseCommentArgs(args: string[]): { pr: number; files: string[] } | null {
  let pr: number | undefined;
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--pr" && /^\d+$/.test(v ?? "")) pr = Number(v);
    else if (args[i] === "--file" && v && !v.startsWith("--")) files.push(v);
    else return null;
  }
  return pr === undefined ? null : { pr, files };
}

function snapshotArgs(args: string[]): SnapshotOptions | null {
  const opts: SnapshotOptions = { target: "", within: "body", clicks: [], headed: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--headed") opts.headed = true;
    else if (a === "--keep-session") process.env[KEEP_SESSION_ENV] = "1";
    else if (a === "--out" || a === "--within" || a === "--click") {
      const v = args[++i];
      if (v === undefined) return null;
      if (a === "--out") opts.out = v;
      else if (a === "--within") opts.within = v;
      else opts.clicks.push(v);
    } else if (!opts.target && !a.startsWith("--")) opts.target = a;
    else return null;
  }
  return opts.target ? opts : null;
}

/** `--in`, `--out` and `--job-result` of `combine`, or null on anything else. */
function combineArgs(args: string[]): { in?: string; out?: string; jobResult?: JobResult } | null {
  const found: { in?: string; out?: string; jobResult?: JobResult } = {};
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (!v || v.startsWith("--")) return null;
    if (args[i] === "--in") found.in = v;
    else if (args[i] === "--out") found.out = v;
    else if (args[i] === "--job-result" && (JOB_RESULTS as readonly string[]).includes(v)) found.jobResult = v as JobResult;
    else return null;
  }
  return found;
}

/** Commands that count toward the local work session of `budget`. */
const SESSION_COMMANDS = ["run", "snapshot", "status", "theme", "budget"];

/** The folder whose `page-loads.jsonl` this command writes: `--out` of run and status, else the config's output folder. */
function sessionDir(command: string, args: string[]): string | null {
  const i = args.indexOf("--out");
  if ((command === "run" || command === "status") && i !== -1 && args[i + 1] && !args[i + 1].startsWith("--")) return resolve(args[i + 1]);
  try {
    return loadConfig().outputDir;
  } catch {
    return null;
  }
}

async function main(command: string | undefined, args: string[]): Promise<number> {
  const rest = command === "matrix" ? args : takeTarget(args);
  const dir = rest && command && SESSION_COMMANDS.includes(command) && runEnvironment() === "local" ? sessionDir(command, rest) : null;
  const session = dir ? touchSession(dir, Date.now(), command === "budget" && rest?.includes("--reset")) : null;
  if (command === "budget") {
    if (!dir || !session || rest?.some((a) => a !== "--reset")) {
      console.error(runEnvironment() === "ci" ? "storefront-checks: budget counts a local work session; a CI run starts fresh every time." : USAGE);
      return 2;
    }
    for (const line of budgetLines(dir, Date.now(), session)) console.log(line);
    return 0;
  }
  try {
    return await dispatch(command, args);
  } finally {
    if (dir) markActivity(dir, Date.now());
  }
}

async function dispatch(command: string | undefined, args: string[]): Promise<number> {
  if (command === "matrix" && args.length === 0) {
    const jobs = parallelJobs();
    console.log(JSON.stringify({ shard: Array.from({ length: jobs }, (_, i) => i + 1) }));
    return 0;
  }
  const rest = takeTarget(args);
  if (!rest) {
    console.error(USAGE);
    return 2;
  }
  if (command === "run") return run(rest);
  if (command === "branch") {
    const { branchCommand } = await import("./branch");
    const { realGh } = await import("./ci");
    return branchCommand(rest, process.cwd(), realGh);
  }
  if (command === "skill") {
    const { skillCommand } = await import("./skill");
    return skillCommand(rest);
  }
  if (command === "clean" && rest.length === 0) return clean();
  if (command === "config" && rest.length === 0) {
    const { printConfig } = await import("./config-info");
    return printConfig();
  }
  const combining = command === "combine" ? combineArgs(rest) : null;
  if (combining) {
    const config = loadConfig();
    const { combine } = await import("./combine-shards");
    return combine(config, combining.in ? resolve(combining.in) : config.outputDir, combining.out ? resolve(combining.out) : config.outputDir, combining.jobResult);
  }
  if (command === "ci") {
    const { ci, ciArgs, realGh } = await import("./ci");
    const opts = ciArgs(rest);
    if (!opts) {
      console.error(USAGE);
      return 2;
    }
    let outRoot = resolve(".storefront-checks");
    try {
      outRoot = resolve((rawConfig() as { outputDir?: string }).outputDir ?? ".storefront-checks");
    } catch {
      // No config file: the default output folder.
    }
    let localDir = outRoot;
    let target: string | null = process.env[TARGET_ENV] || null;
    try {
      const config = loadConfig();
      localDir = config.outputDir;
      target = config.target;
    } catch {
      // No usable config here: compare with the default output folder only.
    }
    return ci(opts, target, { gh: realGh, outRoot, localDir, cwd: process.cwd(), now: Date.now, log: (l) => console.log(l), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  }
  if (command === "password") {
    const { passwordCommand } = await import("./password");
    return passwordCommand(loadConfig(), rest);
  }
  if (command === "theme") {
    const config = loadConfig();
    const { themeCommand } = await import("./theme");
    if (rest[0] === "--use-published" || rest[0] === "--name") applyStoredPassword(config);
    return themeCommand(config, rest);
  }
  if (command === "status" || command === "snapshot") {
    const config = loadConfig();
    applyStoredPassword(config);
    console.log(`storefront-checks: ${themeLine(config)}`);
  }
  if (command === "status") {
    const pages = takeOut(rest);
    if (!pages || pages.some((p) => p.startsWith("--"))) {
      console.error(USAGE);
      return 2;
    }
    warnVersionMismatch();
    const { status } = await import("./status");
    return status(pages);
  }
  const commentArgs = command === "comment" ? parseCommentArgs(rest) : null;
  if (commentArgs) {
    const { comment } = await import("./comment");
    return comment(loadConfig(), commentArgs.pr, commentArgs.files);
  }
  if (command === "install-browser") {
    const code = node([playwrightCli, "install", "chromium", ...rest]);
    if (code === 0) console.log(`storefront-checks: Chromium for Playwright ${(JSON.parse(readFileSync(join(dirname(playwrightCli), "package.json"), "utf8")) as { version: string }).version} is installed.`);
    return code;
  }
  if (command === "steps") {
    try {
      console.log(listSteps());
      return 0;
    } catch (e) {
      console.error(`storefront-checks steps: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  const opts = command === "snapshot" ? snapshotArgs(rest) : null;
  if (opts) {
    warnVersionMismatch();
    // Loaded only here: it reads the project config and element map on import, which `steps` must not need.
    const { snapshot } = await import("./snapshot");
    return snapshot(opts);
  }
  console.error(USAGE);
  return 2;
}

const [command, ...rest] = process.argv.slice(2);
main(command, rest).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`storefront-checks: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  },
);
