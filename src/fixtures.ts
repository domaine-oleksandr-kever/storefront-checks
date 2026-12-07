import { test as base } from "playwright-bdd";
import { project } from "./project";
import { trackPageLoads } from "./session";
import { carriedHops, installSignature, resolveSignature, servedSigned } from "./crawler";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Attempt,
  BACKOFF_ANNOTATION,
  BLOCK_ANNOTATION,
  CARRIED_HOPS_ANNOTATION,
  BLOCKED_STATUSES,
  CHALLENGE_TEXT,
  NOT_RETRIED_ANNOTATION,
  NOT_RETRIED_TEXT,
  OBSERVED_ANNOTATION,
  REFUSALS_ANNOTATION,
  REFUSED_LIST_ANNOTATION,
  type Block,
  type RunState,
  STOPPED_ANNOTATION,
  backoffMs,
  blocksOf,
  describeBlocks,
  DOCUMENTS_ANNOTATION,
  type DocumentResponse,
  ERROR_PAGE_ANNOTATION,
  errorPageMessage,
  documentOf,
  STORE_ERROR_PAGE_TEXT,
  STORE_ERRORS_ANNOTATION,
  groupBlocks,
  startStep,
  stepDependsOn,
} from "./blocks";
import { patchLocatorActions, state as spotlightState, watchedMatchers, watching } from "./spotlight";
import { endScenario } from "./walkthrough";
import { expect as baseExpect } from "@playwright/test";
import { EVIDENCE_ANNOTATION, type FailedRequest, pushCapped, type RawEvidence, stripQueries } from "./diagnosis";

/** Where the backoff state lives; the CLI empties it at the start of every run. */
export const BLOCKS_DIR = "blocks";
const stateFile = () => join(project.outputDir, BLOCKS_DIR, "run.json");
const attemptFile = (testId: string) => join(project.outputDir, BLOCKS_DIR, `${testId.replace(/\W+/g, "-")}.json`);
function readJson<T>(file: string): T | undefined {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : undefined;
}
function writeJson(file: string, value: unknown): void {
  mkdirSync(join(project.outputDir, BLOCKS_DIR), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** Values one step remembers for a later step in the same scenario; element map `{placeholders}` read them. */
export type Memory = Record<string, string | number>;

/** Failed store requests and console errors of the current step; a BeforeStep hook empties both. */
export type StepEvidence = { failedRequests: FailedRequest[]; consoleErrors: string[]; reset: () => void };

/** `Shopify.theme.id` of the open page, or null; bounded, because evaluate has no timeout of its own. */
async function servedThemeId(page: import("@playwright/test").Page): Promise<string | null> {
  const read = page.evaluate(() => (globalThis as { Shopify?: { theme?: { id?: unknown } } }).Shopify?.theme?.id ?? null).catch(() => null);
  const id = await Promise.race([read, new Promise<null>((r) => setTimeout(() => r(null), 1000))]);
  return id === null || id === undefined ? null : String(id);
}

export const test = base.extend<{ stepEvidence: StepEvidence; memory: Memory; pageLoads: void; walkthrough: void; pending: void; knownLimitation: void; storeGate: void; storeBlocks: void; crawlerSignature: void }>({
  stepEvidence: async ({}, use) => {
    const evidence: StepEvidence = {
      failedRequests: [],
      consoleErrors: [],
      reset() {
        evidence.failedRequests.length = 0;
        evidence.consoleErrors.length = 0;
      },
    };
    await use(evidence);
  },
  memory: async ({}, use, testInfo) => {
    const memory: Memory = {};
    await use(memory);
    if (Object.keys(memory).length) testInfo.annotations.push({ type: OBSERVED_ANNOTATION, description: JSON.stringify(memory) });
  },
  // The CLI has already checked the signature, so this only installs it; it signs nothing for other hosts.
  crawlerSignature: [
    async ({ context }, use, testInfo) => {
      const sig = project.crawlerSignature;
      if (sig) await installSignature(context, project.origin, resolveSignature(sig), sig.transport);
      await use();
      const hops = carriedHops(context);
      if (hops.length) testInfo.annotations.push({ type: CARRIED_HOPS_ANNOTATION, description: JSON.stringify(hops) });
    },
    { auto: true },
  ],
  // A scenario tagged @pending is expected to fail; Playwright then does not count its failure towards --max-failures.
  pending: [
    async ({}, use, testInfo) => {
      if (testInfo.tags.includes("@pending")) testInfo.fail();
      await use();
    },
    { auto: true },
  ],
  // A @known-limitation scenario never counts as a failure, so it neither turns Playwright red nor stops --max-failures; the summary reports its real result.
  knownLimitation: [
    async ({}, use, testInfo) => {
      await use();
      if (testInfo.tags.some((t) => t === "@known-limitation" || t.startsWith("@known-limitation:"))) testInfo.expectedStatus = testInfo.status ?? "passed";
    },
    { auto: true },
  ],
  // Before a test: stop after repeated refusals, back off while a refusal's cooldown lasts, and retry only a refused test.
  storeGate: [
    async ({}, use, testInfo) => {
      const state = readJson<RunState>(stateFile()) ?? {};
      const step = startStep(testInfo.retry, state, readJson<Attempt>(attemptFile(testInfo.testId)));
      if (step.kind === "stop") {
        testInfo.annotations.push({ type: STOPPED_ANNOTATION });
        testInfo.skip(true, "not run: the store kept refusing after one backoff, so the run stopped");
      } else if (step.kind === "repeat-failure") {
        testInfo.annotations.push({ type: NOT_RETRIED_ANNOTATION });
        throw new Error(`${NOT_RETRIED_TEXT}: no page was opened; the first attempt's error was: ${step.message}`);
      } else if (step.waitMs > 0) {
        testInfo.annotations.push({ type: BACKOFF_ANNOTATION, description: String(Math.round(step.waitMs / 1000)) });
        testInfo.setTimeout(testInfo.timeout + step.waitMs);
        await new Promise((r) => setTimeout(r, step.waitMs));
        const { backoffMs: _done, ...rest } = readJson<RunState>(stateFile()) ?? {};
        writeJson(stateFile(), rest);
      }
      await use();
    },
    { auto: true },
  ],
  // A failed test during which the store refused requests a step depends on is reported as "could not check" (see summary.ts).
  storeBlocks: [
    async ({ context, page, storeGate, crawlerSignature, stepEvidence }, use, testInfo) => {
      void storeGate;
      void crawlerSignature;
      const blocks = blocksOf(context);
      const others: Block[] = [];
      const errors: Block[] = [];
      const documents: DocumentResponse[] = [];
      const storeHost = new URL(project.origin).host;
      context.on("response", (res) => {
        const req = res.request();
        const u = new URL(res.url());
        let pageHost = "";
        let pageUrl = "";
        let mainNavigation = false;
        try {
          const frame = req.frame();
          // The store may redirect to its primary domain, so the page's own host counts as the store too.
          pageUrl = frame.page().url();
          pageHost = new URL(pageUrl).host;
          mainNavigation = req.isNavigationRequest() && frame === frame.page().mainFrame();
        } catch {
          // A service worker request has no frame.
        }
        if (u.host !== storeHost && u.host !== pageHost) return;
        if (res.status() >= 400) pushCapped(stepEvidence.failedRequests, { method: req.method(), path: u.pathname, status: res.status() });
        if (mainNavigation) documents.push(documentOf(res.url(), res.status(), servedSigned(context, res)));
        if (res.status() >= 500) errors.push({ status: res.status(), path: u.pathname });
        if (!BLOCKED_STATUSES.includes(res.status())) return;
        const block = { status: res.status(), path: u.pathname, retryAfter: res.headers()["retry-after"] };
        (stepDependsOn(res.url(), mainNavigation, pageUrl) ? blocks : others).push(block);
      });
      context.on("requestfailed", (req) => {
        const u = new URL(req.url());
        if (u.host === storeHost) pushCapped(stepEvidence.failedRequests, { method: req.method(), path: u.pathname, failure: req.failure()?.errorText ?? "failed" });
      });
      context.on("console", (msg) => {
        if (msg.type() === "error") pushCapped(stepEvidence.consoleErrors, stripQueries(msg.text()).slice(0, 500));
      });
      await use();
      const failed = testInfo.status !== "passed" && testInfo.status !== "skipped";
      if (failed && CHALLENGE_TEXT.test(await page.title().catch(() => ""))) blocks.push({ status: "challenge", path: new URL(page.url()).pathname });
      const evidence: RawEvidence = { themeServed: await servedThemeId(page) };
      if (failed) Object.assign(evidence, { failedRequests: stepEvidence.failedRequests, consoleErrors: stepEvidence.consoleErrors, refusals: groupBlocks([...blocks, ...others]) });
      testInfo.annotations.push({ type: EVIDENCE_ANNOTATION, description: JSON.stringify(evidence) });
      if (errors.length) testInfo.annotations.push({ type: STORE_ERRORS_ANNOTATION, description: JSON.stringify(groupBlocks(errors)) });
      // Every test records its documents, so a passing local run can be compared with a failing CI run.
      testInfo.annotations.push({ type: DOCUMENTS_ANNOTATION, description: JSON.stringify(documents) });
      if (failed) {
        const text = await page.locator("body").innerText({ timeout: 1000 }).catch(() => "");
        if (STORE_ERROR_PAGE_TEXT.test(text.slice(0, 2000))) testInfo.annotations.push({ type: ERROR_PAGE_ANNOTATION, description: errorPageMessage(documents.at(-1)?.status) });
      }
      if (blocks.length) testInfo.annotations.push({ type: REFUSALS_ANNOTATION, description: String(blocks.length) });
      if (blocks.length || others.length) testInfo.annotations.push({ type: REFUSED_LIST_ANNOTATION, description: JSON.stringify({ requests: groupBlocks(blocks), other: others.length }) });
      if (!failed) return;
      if (!blocks.length) {
        writeJson(attemptFile(testInfo.testId), { blocked: false, message: testInfo.error?.message ?? "failed" } satisfies Attempt);
        return;
      }
      testInfo.annotations.push({ type: BLOCK_ANNOTATION, description: describeBlocks(blocks, others.length) });
      writeJson(attemptFile(testInfo.testId), { blocked: true } satisfies Attempt);
      const state = readJson<RunState>(stateFile()) ?? {};
      if (testInfo.retry > 0) state.stopped = true;
      else state.backoffMs = backoffMs([...blocks].reverse().find((b) => b.retryAfter)?.retryAfter, project.blockedBackoffMs);
      writeJson(stateFile(), state);
    },
    { auto: true },
  ],
  // Under --show and for the walkthrough, functional scenarios outline what they act on; the unlock and scans never do.
  walkthrough: [
    async ({ page }, use, testInfo) => {
      const on = watching() && testInfo.project.name === "functional";
      if (on) {
        patchLocatorActions(page.locator("body"));
        spotlightState.active = true;
      }
      try {
        await use();
      } finally {
        Object.assign(spotlightState, { active: false, last: null, observed: null });
        if (on) endScenario(project.outputDir, testInfo.status);
      }
    },
    { auto: true },
  ],
  // Logs the page opens of every test, setup included, to keep the store traffic visible.
  pageLoads: [
    async ({ context }, use, testInfo) => {
      trackPageLoads(context, project.outputDir, testInfo.titlePath.slice(1).join(" > "));
      await use();
    },
    { auto: true },
  ],
});

/** Playwright's `expect`; while watching, a locator's matchers first outline the element and record what it shows. */
export const expect: typeof baseExpect = watching() ? new Proxy(baseExpect, { apply: (target, thisArg, args: unknown[]) => watchedMatchers(Reflect.apply(target, thisArg, args) as object, args[0]) }) : baseExpect;
