/**
 * The walkthrough: one viewport screenshot per scenario step under `<outputDir>/walkthrough/`, and
 * one self-contained `walkthrough.html` listing each scenario's Gherkin steps with their screenshot,
 * result and, for assertions, the value observed. The Playwright process records the steps; the CLI
 * redacts the recorded `steps.json` files and writes the HTML after the run.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { clearOutline, drawOutline, MAX_SHOTS_PER_SCENARIO, onPasswordPage, state } from "./spotlight";

export const WALKTHROUGH_DIR = "walkthrough";
export const WALKTHROUGH_FILE = "walkthrough.html";

/** The last run's files a new run deletes first; the walkthrough only when this run writes a new one. */
export function staleOutputs(existing: string[], writesWalkthrough: boolean): string[] {
  return ["report.json", "gen", "blocks", ...(writesWalkthrough ? [WALKTHROUGH_DIR] : []), ...existing.filter((f) => /^axe-.*\.json$/.test(f))];
}

export type StepRecord = { text: string; status: "pass" | "fail" | "not run"; shot?: string; observed?: string; note?: string };
export type ScenarioRecord = { scenario: string; attempt: number; startedAt: string; outcome?: string; steps: StepRecord[] };

let current: { folder: string; record: ScenarioRecord; gherkin: string[] } | null = null;

/** Folder name for one attempt of one test, unique per test id, retry and repeat. */
export function scenarioFolder(testInfo: Pick<TestInfo, "titlePath" | "testId" | "retry" | "repeatEachIndex">): string {
  const name = testInfo.titlePath.slice(-1)[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "scenario";
  return `${name}-${testInfo.testId.replace(/\W+/g, "").slice(-8)}-r${testInfo.retry}${testInfo.repeatEachIndex ? `-x${testInfo.repeatEachIndex}` : ""}`;
}

/**
 * After a step: one screenshot with the last acted-on element outlined, unless the page is the
 * password page or the scenario has had MAX_SHOTS_PER_SCENARIO already. Never throws: a walkthrough
 * problem must not fail a check.
 */
export async function recordStep(page: Page, outputDir: string, testInfo: TestInfo, gherkin: string[], text: string, error: unknown, observed: string[]): Promise<void> {
  try {
    if (!current) current = { folder: scenarioFolder(testInfo), gherkin, record: { scenario: testInfo.titlePath.slice(1).join(" > "), attempt: testInfo.retry + 1, startedAt: new Date().toISOString(), steps: [] } };
    const index = current.record.steps.length + 1;
    const step: StepRecord = { text: gherkin[index - 1] ?? text, status: error === undefined ? "pass" : "fail" };
    const seen = observed.filter(Boolean).join("; ");
    if (seen) step.observed = seen;
    if (onPasswordPage(page)) step.note = "the password page is never captured";
    else if (index > MAX_SHOTS_PER_SCENARIO) step.note = `no screenshot after step ${MAX_SHOTS_PER_SCENARIO}`;
    else {
      const file = `${String(index).padStart(2, "0")}.jpg`;
      mkdirSync(join(outputDir, WALKTHROUGH_DIR, current.folder), { recursive: true });
      const outlined = state.last ? await drawOutline(state.last) : false;
      try {
        await page.screenshot({ path: join(outputDir, WALKTHROUGH_DIR, current.folder, file), type: "jpeg", quality: 60, timeout: 5000 });
        step.shot = `${current.folder}/${file}`;
      } catch {
        step.note = "no screenshot: the page could not be captured";
      } finally {
        if (outlined) await clearOutline(page);
      }
    }
    current.record.steps.push(step);
  } catch {
    // The walkthrough is a view of the run, never part of its result.
  }
}

/** Writes the scenario's record, listing steps that never ran; nothing when no step was recorded. */
export function endScenario(outputDir: string, outcome: string | undefined): void {
  if (!current) return;
  const { folder, record, gherkin } = current;
  current = null;
  for (let i = record.steps.length; i < gherkin.length; i++) record.steps.push({ text: gherkin[i], status: "not run" });
  record.outcome = outcome;
  try {
    mkdirSync(join(outputDir, WALKTHROUGH_DIR, folder), { recursive: true });
    writeFileSync(join(outputDir, WALKTHROUGH_DIR, folder, "steps.json"), JSON.stringify(record, null, 2));
  } catch {
    // As above.
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
const MARK: Record<StepRecord["status"], string> = { pass: "✓ passed", fail: "✗ failed", "not run": "– not run" };

/** The HTML page for these records; `clean` redacts each text before it is written. */
export function walkthroughHtml(records: ScenarioRecord[], title: string, clean: (s: string) => string = (s) => s): string {
  const t = (s: string) => escapeHtml(clean(s));
  const sections = records.map((r) => {
    const steps = r.steps
      .map(
        (s, i) => `<li class="${s.status.replace(" ", "-")}">
<p><span class="mark">${MARK[s.status]}</span> <code>${t(s.text)}</code></p>
${s.observed ? `<p class="observed">Observed: ${t(s.observed)}</p>` : ""}${s.note ? `<p class="note">${t(s.note)}</p>` : ""}
${s.shot ? `<img src="${t(s.shot)}" alt="Step ${i + 1} after it ran" loading="lazy">` : ""}
</li>`,
      )
      .join("\n");
    return `<section>
<h2>${t(r.scenario)}${r.attempt > 1 ? ` (attempt ${r.attempt})` : ""}</h2>
<p class="outcome">Result: ${t(r.outcome ?? "unknown")}</p>
<ol>
${steps}
</ol>
</section>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t(title)}</title>
<style>
:root { color-scheme: light dark; --bg: #fff; --fg: #1a1a1a; --muted: #5c5c5c; --line: #ddd; --pass: #12703a; --fail: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg: #161616; --fg: #ececec; --muted: #a8a8a8; --line: #333; --pass: #6fd08f; --fail: #ff8a80; } }
body { background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 960px; padding: 16px; }
section { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 24px; }
ol { padding-left: 1.5em; } li { margin: 16px 0; }
.mark { font-weight: 600; } .pass .mark { color: var(--pass); } .fail .mark { color: var(--fail); } .not-run { color: var(--muted); }
.observed, .note, .outcome { color: var(--muted); margin: 4px 0; }
img { display: block; max-width: 100%; height: auto; border: 1px solid var(--line); margin-top: 8px; }
code { white-space: pre-wrap; }
</style>
</head>
<body>
<h1>${t(title)}</h1>
<p>Each screenshot shows the page right after its step; the element the step acted on or checked is outlined.</p>
${sections.join("\n") || "<p>No scenario steps were recorded.</p>"}
</body>
</html>
`;
}

/** Writes `walkthrough.html` from the recorded scenarios and returns its path, or null when none was recorded. */
export function writeWalkthrough(outputDir: string, title: string, clean: (s: string) => string): string | null {
  const dir = join(outputDir, WALKTHROUGH_DIR);
  if (!existsSync(dir)) return null;
  const records = readdirSync(dir)
    .map((f) => join(dir, f, "steps.json"))
    .filter((f) => existsSync(f))
    .map((f) => {
      const text = clean(readFileSync(f, "utf8"));
      writeFileSync(f, text);
      return JSON.parse(text) as ScenarioRecord;
    })
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  if (!records.length) return null;
  const file = join(dir, WALKTHROUGH_FILE);
  writeFileSync(file, walkthroughHtml(records, title, clean));
  return file;
}
