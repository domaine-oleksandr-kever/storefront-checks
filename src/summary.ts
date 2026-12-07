/** Turns Playwright's JSON report into per-check outcomes, a results JSON and a Markdown summary. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectConfig } from "./config";
import { BACKOFF_ANNOTATION, BLOCK_ANNOTATION, NOT_RETRIED_ANNOTATION, OBSERVED_ANNOTATION, REFUSALS_ANNOTATION, REFUSED_LIST_ANNOTATION, type RefusedPath, STOPPED_ANNOTATION, DOCUMENTS_ANNOTATION, type DocumentResponse, ERROR_PAGE_ANNOTATION, STORE_ERRORS_ANNOTATION, CARRIED_HOPS_ANNOTATION, describeDocuments, describeStoreErrors, storeErrorLead } from "./blocks";
import { EVIDENCE_ANNOTATION, expectedReceived, type RawEvidence, type ScenarioDiagnosis, shapeEvidence, snapshotText } from "./diagnosis";
import { CONTROL_RUN_VALUE, expiryWarning, redact, SWITCH_ENV, type SignatureStatus, signatureBlocksRun, signatureLabel, signatureStatus, signatureStopReason, type UnsignedReason, withSignedHint } from "./crawler";

/**
 * A scenario tagged @pending is expected to fail until a developer's change lands: failing is
 * "expected to fail", passing is "pending now passes" and fails the run so someone removes the tag.
 * A scenario tagged @known-limitation:<id> is limited by a store fact recorded in the store profile:
 * it runs and reports "known limitation: passed" or "known limitation: failed", and never fails the run.
 * "not run" is a test Playwright skipped after `--max-failures` was reached.
 */
export type Outcome =
  | "fail"
  | "pending now passes"
  | "could not check"
  | "expected to fail"
  | "known limitation: failed"
  | "known limitation: passed"
  | "not run"
  | "pass";
/** `observed` holds the values the scenario remembered (counts, variant ids, quantities); results.json only. */
/** `refused` is the full list of refused requests the scenario depends on, which the message shortens to five. */
/** A failing row also carries its main-frame `documents` (parameter names only) and its `storeErrors` (answers of 500 or more). */
/** When the store answered with a server error, `message` is the short account and `error` the raw error text. */
export type Row = {
  check: string;
  scenario: string;
  outcome: Outcome;
  step?: string;
  message?: string;
  refused?: RefusedPath[];
  documents?: DocumentResponse[];
  storeErrors?: RefusedPath[];
  error?: string;
  observed?: Record<string, string | number>;
  /** diagnosis.json's extra evidence for this row; left out of results.json. */
  evidence?: Pick<ScenarioDiagnosis, "themeServed" | "documents" | "expected" | "received" | "failedRequests" | "consoleErrors" | "refusals" | "snapshot">;
};
/** A store error with the scenarios (and failing step) or setup steps it happened in. */
export type StoreError = RefusedPath & { in?: string[] };
/** Store-host answers of 500 or more over the whole run. */
export type StoreErrors = { count: number; requests: StoreError[] };
/**
 * Store refusals over the whole run: refused requests checks depend on (`refused`, listed in `requests`),
 * other refused store requests (`other`), backoffs taken (and their seconds), and whether the run stopped.
 */
export type Refusals = { refused: number; other: number; requests: RefusedPath[]; backoffs: number; backoffSeconds: number; stopped: boolean };
/** The signature as results.json carries it: no values, only dates, the transport and shape facts. */
export type SignatureSummary = Pick<SignatureStatus, "state" | "expires" | "source" | "transport" | "created" | "shape" | "hint"> & {
  /** "browser" transport: redirect hops to another host (`host path`) that carried the headers. */
  carriedHops?: string[];
};
/** Where the CI workflow in docs/ci.md uploads results.json and the page states. */
export const DETAILS_ARTIFACT = "failure-details";
/**
 * `notices` are the paragraphs above the table and `sections` the lines below it, so `combine` can
 * rebuild one comment from several shards; `pageLoads` counts this run's main-frame document loads.
 */
export type Summary = {
  rows: Row[];
  exitCode: 0 | 1 | 2;
  markdown: string;
  refusals: Refusals;
  storeErrors: StoreErrors;
  signature: SignatureSummary;
  signatureLabel: string;
  setupProblem: string | null;
  notices: string[];
  sections: string[];
  pageLoads: number | null;
};

/** Hidden marker so a later run can find and update the same PR comment; one per target. */
export function marker(target: string | null): string {
  return `<!-- storefront-checks:summary${target ? `:${target}` : ""} -->`;
}
const SETUP_PROJECTS = ["probe", "setup"];
const CHECK_ORDER = ["functional", "accessibility"];

/** File the accessibility scan of one page writes its violations to. */
export function axeFile(outputDir: string, pageName: string): string {
  return join(outputDir, `axe-${pageName.replace(/\W+/g, "-")}.json`);
}

type Step = { title: string; error?: unknown; steps?: Step[] };
type Annotation = { type: string; description?: string };
type Result = { status: string; error?: { message?: string }; errors?: { message?: string }[]; steps?: Step[]; annotations?: Annotation[]; attachments?: { name: string; path?: string }[] };
type Spec = { title: string; tags?: string[]; tests: { projectName: string; status: string; results: Result[]; annotations?: Annotation[] }[] };
export const PENDING_TAG = "pending";
export const LIMITATION_TAG = "known-limitation";
type Suite = { title: string; file?: string; specs?: Spec[]; suites?: Suite[] };

/**
 * The first lines of each error (up to its call log), and, when a click was blocked, the element
 * Playwright saw intercepting it. Full detail stays in report.json and test-results/.
 */
function cleanMessage(raws: (string | undefined)[], secrets: string[]): string {
  const heads: string[] = [];
  let blocker: string | undefined;
  for (const raw of raws) {
    let text = (raw ?? "").replace(/\x1b\[[0-9;]*m/g, "");
    text = redact(text, secrets);
    const lines = text.split("\n").map((l) => l.trim());
    const end = lines.findIndex((l) => /^Call log:/.test(l));
    const head = lines
      .slice(0, end === -1 ? undefined : end)
      .filter((l) => l && !/^at /.test(l))
      .slice(0, 6)
      .join(" ");
    if (head && !heads.includes(head)) heads.push(head);
    blocker = [...lines].reverse().find((l) => /intercepts pointer events/.test(l)) ?? blocker;
  }
  const message = heads.join(" / ");
  const covered = blocker ? `Click blocked: ${blocker.replace(/^-\s*/, "").slice(0, 200)} (an overlay or dialog covered the target). ` : "";
  return (covered + message).slice(0, 600);
}

/**
 * Entries of the profile's "Known limitations" section, by id: each is a `### <id>: <title>` heading.
 * Returns an empty map when the file is missing.
 */
export function knownLimitations(profile: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(profile)) return found;
  let inSection = false;
  for (const line of readFileSync(profile, "utf8").replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    if (/^##\s/.test(line)) inSection = /^##\s+Known limitations\s*$/i.test(line);
    const entry = inSection && line.match(/^###\s+([\w-]+):\s*(.+?)\s*$/);
    if (entry) found.set(entry[1], entry[2]);
  }
  return found;
}

function failingStep(steps: Step[] | undefined): string | undefined {
  return steps?.find((s) => s.error)?.title;
}

type RefusedList = { requests?: RefusedPath[]; other?: number };
const refusedList = (description: string | undefined): RefusedList => {
  try {
    return JSON.parse(description ?? "") as RefusedList;
  } catch {
    return {};
  }
};

/**
 * `reportFile` is null when the run stopped before opening any page; `signature` defaults to the
 * status read from the environment.
 */
export function summarize(
  config: ProjectConfig,
  reportFile: string | null,
  secrets: string[],
  now = Date.now(),
  signature = signatureStatus(config.crawlerSignature, process.env, now, config.unsigned),
  pageLoads: number | null = null,
): Summary {
  const signed = !!config.crawlerSignature;
  const rows: Row[] = [];
  const { state, expires, source, transport, created, shape, hint } = signature;
  const sig: SignatureSummary = JSON.parse(JSON.stringify({ state, expires, source, transport, created, shape, hint })) as SignatureSummary;
  const empty: Refusals = { refused: 0, other: 0, requests: [], backoffs: 0, backoffSeconds: 0, stopped: false };
  if (signatureBlocksRun(signature)) {
    rows.push({ check: "setup", scenario: "Crawler signature", outcome: "could not check", message: `COULD NOT CHECK: ${signatureStopReason(signature)}; no page was opened` });
    const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
    const parts = toMarkdown(config, rows, count, undefined, empty, signature, undefined, 0, pageLoads);
    return { rows, exitCode: 2, ...parts, refusals: empty, storeErrors: { count: 0, requests: [] }, signature: sig, signatureLabel: signatureLabel(signature), setupProblem: null, pageLoads };
  }
  let setupProblem: string | undefined;
  const report = reportFile && existsSync(reportFile) ? (JSON.parse(readFileSync(reportFile, "utf8")) as { suites?: Suite[] }) : null;
  if (!report) setupProblem = "Playwright wrote no report";

  const tests: { spec: Spec; t: Spec["tests"][number]; trail: string[] }[] = [];
  const walk = (suite: Suite, trail: string[]) => {
    const isFile = /\.(js|ts|feature)$/.test(suite.title);
    const here = suite.title && !isFile ? [...trail, suite.title] : trail;
    for (const spec of suite.specs ?? []) for (const t of spec.tests) tests.push({ spec, t, trail: here });
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report?.suites ?? []) walk(suite, []);

  const limitations = knownLimitations(config.profile);
  const annotationsOf = (t: Spec["tests"][number], r: Result | undefined) => [...(r?.annotations ?? []), ...(t.annotations ?? [])];
  // The retry of a failure the store did not cause only repeats it, so the first attempt holds the real step and error.
  const resultOf = (t: Spec["tests"][number]) => [...t.results].reverse().find((r) => !r.annotations?.some((a) => a.type === NOT_RETRIED_ANNOTATION)) ?? t.results.at(-1);
  const refusals: Refusals = { ...empty, requests: [] };
  const byPath = new Map<string, RefusedPath>();
  const errorsByPath = new Map<string, StoreError>();
  const jsonOf = <T>(d: string | undefined, fallback: T): T => {
    try {
      return JSON.parse(d ?? "") as T;
    } catch {
      return fallback;
    }
  };
  for (const { spec, t, trail } of tests) {
    const where = SETUP_PROJECTS.includes(t.projectName) ? `setup (${t.projectName})` : [...trail, spec.title].join(" > ");
    for (const r of t.results) {
      for (const a of r.annotations ?? []) {
        if (a.type === REFUSALS_ANNOTATION) refusals.refused += Number(a.description) || 0;
        if (a.type === STORE_ERRORS_ANNOTATION) {
          for (const p of jsonOf<RefusedPath[]>(a.description, [])) {
            const key = `${p.status} ${p.path}`;
            const step = failingStep(r.steps);
            const label = step ? `${where} (step: ${step})` : where;
            const before = errorsByPath.get(key);
            errorsByPath.set(key, { ...p, count: (before?.count ?? 0) + p.count, in: [...new Set([...(before?.in ?? []), label])] });
          }
        }
        if (a.type === REFUSED_LIST_ANNOTATION) {
          const list = refusedList(a.description);
          refusals.other += list.other ?? 0;
          for (const p of list.requests ?? []) {
            const key = `${p.status} ${p.path}`;
            byPath.set(key, { ...p, count: (byPath.get(key)?.count ?? 0) + p.count });
          }
        }
        if (a.type === BACKOFF_ANNOTATION) Object.assign(refusals, { backoffs: refusals.backoffs + 1, backoffSeconds: refusals.backoffSeconds + (Number(a.description) || 0) });
        if (a.type === STOPPED_ANNOTATION) refusals.stopped = true;
        if (a.type === CARRIED_HOPS_ANNOTATION) sig.carriedHops = [...(sig.carriedHops ?? []), ...jsonOf<string[]>(a.description, [])];
      }
    }
  }
  refusals.requests = [...byPath.values()].sort((a, b) => b.count - a.count);
  const errorOf = (result: Result | undefined) => cleanMessage(result?.errors?.length ? result.errors.map((e) => e.message) : [result?.error?.message], secrets);
  // A result that did not pass while the store refused requests its steps depend on says nothing about the theme.
  const blockOf = (t: Spec["tests"][number], result: Result | undefined) =>
    result?.status === "passed" ? undefined : annotationsOf(t, result).find((a) => a.type === BLOCK_ANNOTATION)?.description;
  // The refusal list is never cut; only the error after it is shortened to fit.
  const messageOf = (t: Spec["tests"][number], result: Result | undefined) => {
    const block = blockOf(t, result);
    const error = errorOf(result);
    if (!block) return error;
    const room = Math.max(0, 600 - block.length - 3);
    return error && room ? `${block} / ${error.length > room ? `${error.slice(0, room - 1)}…` : error}` : block;
  };
  // Setup first, so every row knows whether the storefront was reached at all.
  for (const { t } of tests) {
    if (SETUP_PROJECTS.includes(t.projectName) && t.status === "unexpected") setupProblem ??= withSignedHint(messageOf(t, resultOf(t)) || "setup failed", signed);
  }

  for (const { spec, t, trail } of tests) {
    if (SETUP_PROJECTS.includes(t.projectName)) continue;
    const repeats = spec.tests.filter((x) => x.projectName === t.projectName);
    const run = repeats.length > 1 ? ` (run ${repeats.indexOf(t) + 1})` : "";
    const result = resultOf(t);
    const message = messageOf(t, result);
    const row: Row = { check: t.projectName, scenario: [...trail, spec.title].join(" > ") + run, outcome: "pass" };
    const failed = (outcome: Outcome) => Object.assign(row, { outcome: /COULD NOT CHECK/.test(message) ? "could not check" : outcome, step: failingStep(result?.steps), message });
    if (t.status === "skipped") Object.assign(row, setupProblem ? { outcome: "could not check", message: "not run: the setup failed (see above)" } : { outcome: "not run", message: annotationsOf(t, result).find((a) => a.type === "skip" && a.description)?.description ?? "skipped after --max-failures was reached" });
    else if (spec.tags?.some((tag) => tag === LIMITATION_TAG || tag.startsWith(`${LIMITATION_TAG}:`))) {
      const id = spec.tags.find((tag) => tag.startsWith(`${LIMITATION_TAG}:`))?.slice(LIMITATION_TAG.length + 1) ?? "";
      const title = limitations.get(id);
      const problem = spec.tags.includes(PENDING_TAG)
        ? "tagged both @pending and @known-limitation; use one"
        : !id
          ? "@known-limitation needs the id of a store profile entry: @known-limitation:<id>"
          : !title
            ? `the store profile has no known limitation "${id}"; add the entry or remove the tag`
            : undefined;
      if (problem) {
        // Without its profile entry the tag must not hide anything: the scenario counts as failed.
        if (result?.status === "passed") Object.assign(row, { outcome: "fail", message: problem });
        else failed("fail").message = [problem, message].filter(Boolean).join(" / ");
      } else if (result?.status === "passed") Object.assign(row, { outcome: "known limitation: passed", message: `${id}: ${title}` });
      else failed("known limitation: failed").message = `${id}: ${title} / ${message}`;
    }
    // Playwright marks a @pending scenario as expected to fail, so its own status is inverted; read the result instead.
    else if (spec.tags?.includes(PENDING_TAG)) {
      if (result?.status === "passed") Object.assign(row, { outcome: "pending now passes", message: "expected to fail but passed: remove the @pending tag" });
      else failed("expected to fail");
    } else if (t.status === "unexpected") failed("fail");
    if (row.outcome === "could not check" && row.message) row.message = withSignedHint(row.message, signed);
    const refused = refusedList(annotationsOf(t, result).find((a) => a.type === REFUSED_LIST_ANNOTATION)?.description).requests;
    if (row.outcome === "could not check" && refused?.length) row.refused = refused;
    if (row.outcome !== "pass" && row.outcome !== "known limitation: passed" && row.outcome !== "not run") {
      const notes = annotationsOf(t, result);
      const documents = jsonOf<DocumentResponse[] | null>(notes.find((a) => a.type === DOCUMENTS_ANNOTATION)?.description, null);
      const storeErrors = jsonOf<RefusedPath[]>(notes.find((a) => a.type === STORE_ERRORS_ANNOTATION)?.description, []);
      if (documents) row.documents = documents;
      if (storeErrors.length) row.storeErrors = storeErrors;
      const errorPage = notes.find((a) => a.type === ERROR_PAGE_ANNOTATION)?.description;
      // A refusal keeps its message: the callout above the table is chosen from it.
      const lead = row.outcome === "could not check" ? undefined : storeErrorLead(documents ?? [], storeErrors, !!errorPage);
      if (lead) Object.assign(row, { error: [errorPage, describeStoreErrors(storeErrors), row.message].filter(Boolean).join(" / "), message: lead });
    }
    const notes = annotationsOf(t, result);
    const failing = row.outcome !== "pass" && row.outcome !== "known limitation: passed" && row.outcome !== "not run";
    const hide = (text: string) => redact(text, secrets);
    row.evidence = {
      documents: jsonOf<DocumentResponse[]>(notes.find((a) => a.type === DOCUMENTS_ANNOTATION)?.description, []),
      ...shapeEvidence(jsonOf<RawEvidence | null>(notes.find((a) => a.type === EVIDENCE_ANNOTATION)?.description, null), hide),
    };
    if (failing) {
      const raw = [result?.error?.message, ...(result?.errors ?? []).map((e) => e.message)].filter(Boolean).join("\n");
      Object.assign(row.evidence, expectedReceived(hide(raw)));
      const snapshot = snapshotText(result?.attachments?.find((a) => a.name === "error-context")?.path, hide);
      if (snapshot) row.evidence.snapshot = snapshot;
    }
    if (config.accessibility?.mode === "report" && row.check === "accessibility" && row.outcome === "pass") row.message = "report only: see the accessibility section below";
    const observed = annotationsOf(t, result).find((a) => a.type === OBSERVED_ANNOTATION)?.description;
    if (observed) {
      try {
        row.observed = JSON.parse(redact(observed, secrets)) as Row["observed"];
      } catch {
        // Not JSON: leave it out.
      }
    }
    rows.push(row);
  }
  const rank = (check: string) => (CHECK_ORDER.includes(check) ? CHECK_ORDER.indexOf(check) : CHECK_ORDER.length);
  rows.sort((a, b) => rank(a.check) - rank(b.check) || a.scenario.localeCompare(b.scenario, "en", { numeric: true }));
  if (rows.length === 0) rows.push({ check: "setup", scenario: "No checks ran", outcome: "could not check", message: setupProblem ? "the setup failed (see above)" : "no scenarios or pages were found" });
  // A row rather than a forced exit code, so `combine` and every other reader of the rows stays non-green too.
  if (signature.state === "control run, unsigned") rows.unshift({ check: "setup", scenario: "Unsigned control run", outcome: "could not check", message: CONTROL_RUN_ROW });

  const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  const exitCode = exitCodeOf(rows, !!setupProblem);
  const errorList = [...errorsByPath.values()].sort((a, b) => b.count - a.count);
  const storeErrors: StoreErrors = { count: errorList.reduce((n, e) => n + e.count, 0), requests: errorList };
  const parts = toMarkdown(config, rows, count, setupProblem, refusals, signature, storeErrors, sig.carriedHops?.length ?? 0, pageLoads);
  return { rows, exitCode, ...parts, refusals, storeErrors, signature: sig, signatureLabel: signatureLabel(signature), setupProblem: setupProblem ?? null, pageLoads };
}

const cell = (s: string | undefined) => (s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || " ";

type Violation = { id: string; impact?: string | null; nodes: unknown[] };
const IMPACTS = ["critical", "serious", "moderate", "minor"];
const MAX_RULES = 10;

/** Per page: violations by impact (rules, with elements in brackets) and the rule ids, most severe first. */
function accessibilityReport(config: ProjectConfig, rows: Row[]): string[] {
  const out = [
    "#### Accessibility (report only)",
    "",
    "Does not change the result. axe-core, WCAG 2.1 A and AA; elements in `overlays.hide` are left out. Counts are rules, with the number of elements in brackets.",
    "",
    "| Page | Critical | Serious | Moderate | Minor | Rules (elements) |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const name of config.accessibility?.pages ?? []) {
    const file = axeFile(config.outputDir, name);
    if (!existsSync(file)) {
      const row = rows.find((r) => r.check === "accessibility" && r.scenario === `accessibility: ${name}`);
      out.push(`| ${cell(name)} | | | | | not scanned: ${cell(row?.message || "the scan did not run")} |`);
      continue;
    }
    const found = (JSON.parse(readFileSync(file, "utf8")) as Violation[]).sort((a, b) => IMPACTS.indexOf(a.impact ?? "") - IMPACTS.indexOf(b.impact ?? "") || b.nodes.length - a.nodes.length);
    const per = IMPACTS.map((i) => {
      const of = found.filter((v) => v.impact === i);
      return of.length ? `${of.length} (${of.reduce((n, v) => n + v.nodes.length, 0)})` : "0";
    });
    const rules = found.slice(0, MAX_RULES).map((v) => `\`${v.id}\` ${v.nodes.length}`);
    if (found.length > MAX_RULES) rules.push(`and ${found.length - MAX_RULES} more`);
    out.push(`| ${cell(name)} | ${per.join(" | ")} | ${rules.join(", ") || "none"} |`);
  }
  return [...out, ""];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function refusalLine({ refused, other, backoffs, backoffSeconds, stopped }: Refusals): string[] {
  if (!refused && !other && !backoffs && !stopped) return [];
  const parts = [
    refused
      ? `**The store refused ${plural(refused, "request")} the checks depend on during this run**${other ? ` (and ${plural(other, "other request")})` : ""}.`
      : `The store refused ${plural(other, "request")} that no check depends on.`,
  ];
  if (backoffs) parts.push(`The runner backed off ${plural(backoffs, "time")} (${backoffSeconds} s in total) and retried the refused scenario once.`);
  if (stopped) parts.push("It was refused again, so the remaining scenarios were not run.");
  return [parts.join(" "), ""];
}

const SIGNED_STATES = ["in use", "expires soon", "expiry unknown"];
const UNSIGNED_REASONS: string[] = ["switched off", "local run, unsigned", "switched off in CI", "control run, unsigned"] satisfies UnsignedReason[];

export const CONTROL_RUN_ROW = `${SWITCH_ENV}=${CONTROL_RUN_VALUE}: the signature was not sent; this result must not be used to approve the pull request`;
export const CONTROL_RUN_NOTICE = `> **Unsigned control run: do not use this result to approve the pull request.** The workflow sets \`${SWITCH_ENV}=${CONTROL_RUN_VALUE}\`, so the crawler signature configured for this store was not sent. This run is never reported as green. Run again without the switch to check the pull request.`;

/** The console line for a configured signature that this run does not send, else undefined. */
export function unsignedRunNote(reason: UnsignedReason | null): string | undefined {
  if (reason === "local run, unsigned") return "local run, unsigned: the crawler signature is configured, but neither of its variables is set on this machine, so requests are unsigned. In CI the signature is required.";
  if (reason === "switched off") return `the crawler signature is switched off for this run (${SWITCH_ENV}=off); requests are unsigned.`;
  if (reason === "control run, unsigned") return `unsigned control run (${SWITCH_ENV}=${CONTROL_RUN_VALUE}): requests are unsigned, and the result is never green; it must not be used to approve the pull request.`;
  return undefined;
}

/** The effective pauses, printed once at the start of a run. */
export function pausesLine(config: Pick<ProjectConfig, "pauseBetweenScenariosMs" | "pauseBetweenPagesMs" | "pauseFactor">): string {
  const s = (ms: number) => `${ms / 1000} s`;
  const why = config.pauseFactor > 1 ? ` (unsigned run: the configured pauses × timing.unsignedPauseFactor ${config.pauseFactor})` : "";
  return `pauses: ${s(config.pauseBetweenScenariosMs)} before each scenario, ${s(config.pauseBetweenPagesMs)} before each further page${why}`;
}

/**
 * The paragraph above the table that names the most likely cause of a "could not check" caused by
 * the store or the signature, and the fix; undefined for any other outcome.
 */
export function cause(signature: SignatureStatus, refusals: Refusals, rows: Row[], setupProblem: string | undefined): string | undefined {
  if (signature.state === "expired") {
    return `**Could not check: the crawler signature has expired.** The crawler signature expired on ${signature.expires}. A store admin must create a new one (Online Store > Preferences > Crawler access) and the two secrets must be replaced. No pages were opened.`;
  }
  if (signature.state === "values swapped") {
    return "**Could not check: the two crawler signature secrets look swapped.** The Signature-Input secret holds a value shaped like a Signature (`label=:…:`) and the Signature secret one shaped like a Signature-Input. Put each value in its own secret. No pages were opened.";
  }
  if (signature.state === "several lines") {
    return `**Could not check: a crawler signature secret holds more than one line.** ${signature.missing.map((m) => `\`${m}\``).join(" and ")} must hold only the value, on one line; a header cannot carry a line break. No pages were opened.`;
  }
  if (signature.state === "switched off in CI") {
    return `**Could not check: the crawler signature was switched off in the workflow.** The crawler signature is configured for this store, and the workflow sets \`${SWITCH_ENV}=off\`, which is not allowed in CI. Remove the switch from the workflow. For a deliberate unsigned control run, set \`${SWITCH_ENV}=${CONTROL_RUN_VALUE}\`; its result cannot approve the pull request. No pages were opened.`;
  }
  if (signature.state === "unknown switch value") {
    return `**Could not check: \`${SWITCH_ENV}\` holds a value CI does not accept.** ${signatureStopReason(signature)}. No pages were opened.`;
  }
  if (signature.state === "secret missing") {
    const many = signature.missing.length > 1;
    return `**Could not check: ${many ? "the crawler signature secrets are" : "a crawler signature secret is"} missing.** The config uses a crawler signature, but the environment variable${many ? "s" : ""} ${signature.missing.map((m) => `\`${m}\``).join(" and ")} ${many ? "are" : "is"} not set or empty. In GitHub Actions, add ${many ? "them" : "it"} as a repository secret (Settings > Secrets and variables > Actions) and pass ${many ? "them" : "it"} in the run step's \`env\`; for a local run, export ${many ? "them" : "it"} in your shell. No pages were opened.`;
  }
  const texts = [setupProblem ?? "", ...rows.filter((r) => r.outcome === "could not check").map((r) => r.message ?? "")].join("\n");
  if (!(setupProblem || rows.some((r) => r.outcome === "could not check")) || !/HTTP 4\d\d|answered 4\d\d|blocked the runner|refused|challenge/i.test(texts)) return undefined;
  const signed = SIGNED_STATES.includes(signature.state);
  const ask = UNSIGNED_REASONS.includes(signature.state) ? "The crawler signature is configured but was not sent in this run; a signed run gets more room." : "Ask the store owner for a crawler signature.";
  if (refusals.requests.some((r) => r.status === "challenge") || /challenge/i.test(texts)) {
    return `**Most likely cause: the store showed a verification page.** The store answered with a verification (challenge) page instead of the storefront, so the checks could not run. ${
      signed
        ? `The requests were signed. Check the signature is for this store's domain; if it is, run less often or contact Shopify Support with the request list from the run's artifact \`${DETAILS_ARTIFACT}\`.`
        : `Unsigned automation gets the strictest limits. ${ask}`
    }`;
  }
  const statuses = new Set<string>(refusals.requests.filter((r) => r.status !== "challenge").map((r) => String(r.status)));
  for (const m of texts.matchAll(/\b(403|429|503)\b/g)) statuses.add(m[1]);
  const http = `HTTP ${statuses.size ? [...statuses].sort().reverse().join("/") : "429 or 403"}`;
  const n = refusals.refused;
  if (signed) {
    return `**Most likely cause: the store limited the runner although its requests were signed.** The store refused ${n ? `${n} signed request${n === 1 ? "" : "s"}` : "signed requests"} (${http}). Check the signature is for this store's domain; if it is, the store's limit was reached — run less often or contact Shopify Support with the request list from the run's artifact \`${DETAILS_ARTIFACT}\`.`;
  }
  return `**Most likely cause: the store limits unsigned automated visits.** The store refused ${n ? plural(n, "request") : "requests"} (${http}). Unsigned automation gets the strictest limits. ${ask}`;
}

/** A collapsed block under the table with the raw error and the documents loaded by each row the store answered with a server error. */
function failureDetails(rows: Row[]): string[] {
  const listed = rows.filter((r) => r.error);
  if (!listed.length) return [];
  return [
    `<details><summary>Failure details (${listed.length})</summary>`,
    "",
    ...listed.map((r) => `- **${cell(r.scenario)}**: ${cell(r.error)}${r.documents?.length ? ` · ${cell(describeDocuments(r.documents))}` : ""}`),
    "",
    `Full details are in the run's artifact \`${DETAILS_ARTIFACT}\`.`,
    "",
    "</details>",
    "",
  ];
}

/** The title's counts: failed, could not check, passed, then the other outcomes that occur. */
export function countsText(count: (o: Outcome) => number): string {
  const extra = [
    count("known limitation: failed") + count("known limitation: passed") > 0
      ? `${count("known limitation: failed")} known limitation failed, ${count("known limitation: passed")} known limitation passed`
      : "",
    count("expected to fail") + count("pending now passes") > 0 ? `${count("expected to fail")} expected to fail, ${count("pending now passes")} pending now passes` : "",
    count("not run") > 0 ? `${count("not run")} not run` : "",
  ].filter(Boolean);
  return `${count("fail")} failed, ${count("could not check")} could not check, ${count("pass")} passed${extra.map((e) => `, ${e}`).join("")}`;
}

/** Exit code from the outcomes: 1 when anything failed, else 2 when anything could not be checked, else 0. */
export function exitCodeOf(rows: Row[], setupProblem = false): 0 | 1 | 2 {
  if (rows.some((r) => r.outcome === "fail" || r.outcome === "pending now passes")) return 1;
  return setupProblem || rows.some((r) => r.outcome === "could not check") ? 2 : 0;
}

/** The run-level line about server errors, naming where each happened. */
export function storeErrorLine(storeErrors: StoreErrors): string {
  const where = storeErrors.requests.slice(0, 5).map((e) => `HTTP ${e.status} on \`${e.path}\`${e.in?.length ? ` in ${e.in.slice(0, 3).join("; ")}` : ""}`);
  const more = storeErrors.requests.length > 5 ? `; and ${storeErrors.requests.length - 5} more` : "";
  return `The store answered ${plural(storeErrors.count, "request")} with a server error (HTTP 500 or above): ${where.join("; ")}${more}. Details are in the run's artifact \`${DETAILS_ARTIFACT}\`.`;
}

/** The status line under the title; `pageLoads`, `environment` and `themeSource` are left out when unknown. */
export function statusLine(host: string, themeId: string, label: string, pageLoads: number | null, environment?: string | null, themeSource?: string | null): string {
  return `Store: \`${host}\` · Theme: \`${themeId}\`${themeSource ? ` (${themeSource})` : ""}${environment ? ` · Run: ${environment === "ci" ? "CI" : environment}` : ""} · Crawler signature: ${label}${pageLoads === null ? "" : ` · Page loads: ${pageLoads}`}`;
}

function toMarkdown(
  config: ProjectConfig,
  rows: Row[],
  count: (o: Outcome) => number,
  setupProblem: string | undefined,
  refusals: Refusals,
  signature: SignatureStatus,
  storeErrors: StoreErrors = { count: 0, requests: [] },
  carried = 0,
  pageLoads: number | null = null,
): { markdown: string; notices: string[]; sections: string[] } {
  const expiry = expiryWarning(signature);
  const reportOnly = config.accessibility?.mode === "report";
  const callout = cause(signature, refusals, rows, setupProblem);
  const title = `### Storefront checks${config.target ? ` (${config.target})` : ""}: ${countsText(count)}`;
  const ranPages = SIGNED_STATES.includes(signature.state);
  const notices = [
    ...(signature.state === "control run, unsigned" ? [CONTROL_RUN_NOTICE] : []),
    ...(expiry ? [`**Warning:** ${expiry}`] : []),
    ...(carried ? [`**Warning:** signed by the browser (experimental): ${plural(carried, "redirect hop")} to another host carried the signature headers, because Chromium keeps added headers on redirects. Use this transport only to diagnose.`] : []),
    ...(callout ? [`> ${callout}`] : []),
    ...(config.visual ? ["Visual checks are switched on but not implemented yet."] : []),
    ...refusalLine(refusals).filter(Boolean),
    ...(storeErrors.count ? [storeErrorLine(storeErrors)] : []),
    ...(setupProblem ? [`**Setup failed: the runner could not reach or unlock the storefront, so no check ran.** ${cell(setupProblem)}`] : []),
  ];
  // Each block starts with a heading or <details>, except a leading plain paragraph; `combine` relies on that.
  const sections = [
    ...(ranPages ? ["Traces were off for this run, because they record request headers and a crawler signature was in use.", ""] : []),
    ...failureDetails(rows),
    ...(reportOnly && !setupProblem && rows.some((r) => r.check === "accessibility" && r.outcome !== "not run") ? accessibilityReport(config, rows) : []),
  ];
  const markdown = [
    marker(config.target),
    title,
    "",
    statusLine(new URL(config.origin).host, config.themeId, signatureLabel(signature), pageLoads, config.environment, config.themeSource),
    "",
    ...notices.flatMap((n) => [n, ""]),
    ...tableLines(rows),
    "",
    ...sections,
  ].join("\n");
  return { markdown, notices, sections };
}

/** The result table; `shardOf` adds a Shard column for a combined comment. */
export function tableLines<R extends Row>(rows: R[], shardOf?: (r: R) => string): string[] {
  const shard = (r: R) => (shardOf ? ` ${shardOf(r)} |` : "");
  return [
    `| Result |${shardOf ? " Shard |" : ""} Check | Scenario | Failing step | Message |`,
    `| --- |${shardOf ? " --- |" : ""} --- | --- | --- | --- |`,
    ...rows.map((r) => `| ${r.outcome === "pending now passes" || r.outcome === "fail" ? `**${r.outcome}**` : r.outcome} |${shard(r)} ${cell(r.check)} | ${cell(r.scenario)} | ${cell(r.step)} | ${cell(r.message)} |`),
  ];
}
