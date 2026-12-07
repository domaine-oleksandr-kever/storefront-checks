/**
 * `storefront-checks status <page or /path>...`: unlocks the storefront the way a run does, then opens
 * each page once on the pinned theme and records how the store answered it: final path, document
 * status, whether it went out signed, error or challenge page, title, and store-host answers of 400
 * or more. Answers "is this path served to the runner at all" without a scenario. Writes
 * `status.json` and `status.md`; page opens go to `page-loads.jsonl`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, errors } from "@playwright/test";
import { authFile, project } from "./project";
import { pagePath } from "./elements";
import { carriedHops, installSignature, redact, resolveSignature, servedSigned, shapeLines, signatureBlocksRun, signatureLabel, signatureSecrets, signatureStatus, signatureStopReason } from "./crawler";
import { BLOCKED_STATUSES, CHALLENGE_TEXT, groupBlocks, type Block, STORE_ERROR_PAGE_TEXT, type RefusedPath } from "./blocks";
import { CouldNotCheck, NAV_TIMEOUT_MS, pauseBeforeOpen, unlock, url } from "./store";
import { addSavedCookies, reusableSession, trackPageLoads } from "./session";
import { marker, statusLine } from "./summary";

export const MAX_STATUS_PAGES = 12;

export type StatusRow = {
  page: string;
  finalPath: string;
  status: number | null;
  signed: boolean;
  transport: string;
  errorPage: boolean;
  challenge: boolean;
  title: string;
  errors: { count: number; top: RefusedPath[] };
  /** The pinned URL redirected; under "refetch" that hop went out unsigned, so the final URL was opened once more directly. */
  reachedByRedirect: boolean;
  reopened: boolean;
  note?: string;
};

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || " ";

/** `pageLoads` counts every main-frame document load of the command, the unlock and redirects included, so it can exceed the paths checked. */
export function statusMarkdown(target: string | null, host: string, themeId: string, rows: StatusRow[], label: string, stopped: string | undefined, pageLoads: number | null, shape: string[] = [], environment: string | null = null, themeSource: string | null = null): string {
  const yn = (b: boolean) => (b ? "yes" : "no");
  return [
    marker(target),
    `### Storefront status${target ? ` (${target})` : ""}: ${rows.length} path${rows.length === 1 ? "" : "s"} checked`,
    "",
    statusLine(host, themeId, label, pageLoads, environment, themeSource),
    "",
    ...(pageLoads !== null ? ["Page loads count every main-frame document load of this command, the unlock and redirects included.", ""] : []),
    ...(stopped ? [`**Stopped:** ${cell(stopped)}`, ""] : []),
    ...(shape.length ? ["Signature shape (no values):", "", ...shape.map((l) => `- ${l}`), ""] : []),
    "| Page | Final path | Status | Signed | Transport | Error page | Challenge | Title | Store answers >= 400 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| \`${cell(r.page)}\` | \`${cell(r.finalPath)}\` | ${r.status ?? "none"} | ${yn(r.signed)} | ${r.transport} | ${yn(r.errorPage)} | ${yn(r.challenge)} | ${cell(r.title)} | ${r.errors.count}${r.errors.top.length ? `: ${r.errors.top.map((e) => `${e.status} ${cell(e.path)} (${e.count})`).join(", ")}` : ""} |`,
    ),
    "",
  ].join("\n");
}

/** Exit 0 when every document answered below 400, 1 otherwise, 2 on a refusal, a challenge or a failed unlock. */
export async function status(pages: string[]): Promise<number> {
  if (!pages.length || pages.length > MAX_STATUS_PAGES) {
    console.error(`storefront-checks status: give 1 to ${MAX_STATUS_PAGES} pages (names from the element map or /paths)`);
    return 2;
  }
  const sig = signatureStatus(project.crawlerSignature, process.env, Date.now(), project.unsigned);
  const transport = project.crawlerSignature ? (project.crawlerSignature.transport ?? "refetch") : "unsigned";
  const shape = sig.shape && project.crawlerSignature ? shapeLines(sig.shape, project.crawlerSignature) : [];
  for (const line of shape) console.log(`storefront-checks: signature shape: ${line}`);
  const secrets = [process.env[project.passwordEnv], ...signatureSecrets(project.crawlerSignature)].filter((s): s is string => !!s);
  const rows: StatusRow[] = [];
  let stopped: string | undefined;
  let exitCode: 0 | 1 | 2 = 0;
  let hops: string[] = [];
  let pageLoads: number | null = null;
  const write = () => {
    const markdown = redact(statusMarkdown(project.target, new URL(project.origin).host, project.themeId, rows, signatureLabel(sig), stopped, pageLoads, shape, project.environment, project.themeSource), secrets);
    mkdirSync(project.outputDir, { recursive: true });
    const json = { exitCode, environment: project.environment, signature: { state: sig.state, transport, shape: sig.shape ?? null }, stopped: stopped ?? null, pageLoads, carriedHops: hops, rows };
    writeFileSync(join(project.outputDir, "status.json"), redact(JSON.stringify(json, null, 2), secrets));
    writeFileSync(join(project.outputDir, "status.md"), markdown);
    console.log(markdown);
    return exitCode;
  };
  let headers;
  let paths: string[];
  try {
    paths = pages.map((p) => (p.startsWith("/") ? p : pagePath(p)));
    if (signatureBlocksRun(sig)) throw new Error(signatureStopReason(sig));
    headers = project.crawlerSignature ? resolveSignature(project.crawlerSignature) : undefined;
  } catch (e) {
    stopped = `could not check: ${redact(e instanceof Error ? e.message : String(e), secrets)}; no page was opened`;
    console.error(`storefront-checks status: ${stopped}`);
    exitCode = 2;
    return write();
  }
  const browser = await chromium.launch();
  let logLoads: (() => number) | undefined;
  try {
    const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, ...(headers ? { serviceWorkers: "block" as const } : {}) });
    if (headers) await installSignature(context, project.origin, headers, project.crawlerSignature?.transport);
    logLoads = trackPageLoads(context, project.outputDir, `status ${pages.join(" ")}`);
    const saved = reusableSession(authFile);
    if (saved) await addSavedCookies(context, saved);
    const page = await context.newPage();
    const storeHost = new URL(project.origin).host;
    let bucket: Block[] = [];
    context.on("response", (res) => {
      const host = new URL(res.url()).host;
      if (res.status() >= 400 && (host === storeHost || host === new URL(page.url() || project.origin).host)) bucket.push({ status: res.status(), path: new URL(res.url()).pathname });
    });
    hops = carriedHops(context);
    await unlock(page, "/");
    for (const [i, name] of pages.entries()) {
      const path = paths[i];
      bucket = [];
      await pauseBeforeOpen(page);
      let res = null;
      let note: string | undefined;
      try {
        res = await page.goto(url(path), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        await page.waitForLoadState("load", { timeout: project.loadWaitMs }).catch(() => undefined);
      } catch (e) {
        if (!(e instanceof errors.TimeoutError)) throw e;
        note = `did not load within ${NAV_TIMEOUT_MS / 1000} s`;
      }
      const reachedByRedirect = !!res?.request().redirectedFrom();
      let reopened = false;
      if (res && headers && reachedByRedirect && !servedSigned(context, res)) {
        bucket = [];
        await pauseBeforeOpen(page);
        res = await page.goto(page.url(), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        await page.waitForLoadState("load", { timeout: project.loadWaitMs }).catch(() => undefined);
        reopened = true;
      }
      const final = new URL(page.url());
      final.searchParams.delete("preview_theme_id");
      const title = await page.title().catch(() => "");
      const body = await page.locator("body").innerText({ timeout: 1000 }).catch(() => "");
      const row: StatusRow = {
        page: name,
        finalPath: final.pathname + final.search,
        status: res?.status() ?? null,
        signed: !!res && !!headers && servedSigned(context, res),
        transport,
        errorPage: STORE_ERROR_PAGE_TEXT.test(body.slice(0, 2000)),
        challenge: CHALLENGE_TEXT.test(title),
        title: redact(title, secrets).slice(0, 80),
        errors: { count: bucket.length, top: groupBlocks(bucket).slice(0, 3) },
        reachedByRedirect,
        reopened,
        ...(note ? { note } : {}),
      };
      rows.push(row);
      if (row.challenge || (row.status !== null && BLOCKED_STATUSES.includes(row.status))) {
        stopped = `the store ${row.challenge ? "showed a challenge page" : `answered ${row.status}`} for ${name}, so no further page was opened`;
        exitCode = 2;
        break;
      }
      if (row.status === null || row.status >= 400) exitCode = 1;
    }
  } catch (e) {
    stopped = redact(e instanceof Error ? e.message : String(e), secrets);
    exitCode = e instanceof CouldNotCheck ? 2 : 1;
  } finally {
    pageLoads = logLoads?.() ?? null;
    await browser.close();
  }
  return write();
}
