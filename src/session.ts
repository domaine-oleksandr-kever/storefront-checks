/**
 * The saved storefront session (`<outputDir>/auth.json`) and the page-open log.
 *
 * By default a run unlocks the storefront itself and deletes the session at the end. With
 * `--keep-session`, `run` and `snapshot` reuse a session younger than SESSION_MAX_AGE_MS and keep it
 * afterwards, so local discovery does not unlock on every call. The age counts from the last time the
 * password was typed, not from the last reuse. `storefront-checks clean` deletes it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";

export const SESSION_MAX_AGE_MS = 30 * 60_000;
/** Set by the CLI for the Playwright process when `--keep-session` was passed. */
export const KEEP_SESSION_ENV = "STOREFRONT_CHECKS_KEEP_SESSION";

export const keepSession = () => process.env[KEEP_SESSION_ENV] === "1";

/** The session file when it may be reused; an expired one is deleted. */
export function reusableSession(file: string): string | undefined {
  if (!keepSession() || !existsSync(file)) return undefined;
  if (Date.now() - statSync(file).mtimeMs <= SESSION_MAX_AGE_MS) return file;
  rmSync(file, { force: true });
  return undefined;
}

export async function addSavedCookies(context: BrowserContext, file: string): Promise<void> {
  const state = JSON.parse(readFileSync(file, "utf8")) as { cookies?: Parameters<BrowserContext["addCookies"]>[0] };
  await context.addCookies(state.cookies ?? []);
}

/** Saves the session without the cart cookie, so every check starts with an empty bag. `keepAge` leaves the file's age as it was. */
export async function saveSession(context: BrowserContext, file: string, keepAge = false): Promise<void> {
  const since = keepAge && existsSync(file) ? statSync(file).mtime : undefined;
  await context.clearCookies({ name: "cart" });
  await context.storageState({ path: file });
  if (since) utimesSync(file, since, since);
}

/**
 * Appends one line to `page-loads.jsonl` per main-frame document load (redirects included) in a
 * context, as `{ at, test, path }`, and returns a function giving the count so far. One line per
 * load keeps the line count equal to the page loads a summary reports.
 */
export function trackPageLoads(context: BrowserContext, outputDir: string, label: string): () => number {
  let loads = 0;
  context.on("request", (r) => {
    if (!r.isNavigationRequest() || r.frame() !== r.frame().page()?.mainFrame()) return;
    loads++;
    mkdirSync(outputDir, { recursive: true });
    appendFileSync(join(outputDir, PAGE_LOADS_FILE), JSON.stringify({ at: new Date().toISOString(), test: label, path: new URL(r.url()).pathname }) + "\n");
  });
  return () => loads;
}

export const PAGE_LOADS_FILE = "page-loads.jsonl";

/** Page loads one log line stands for: its `loads` in the per-test format of 0.0.13 and earlier, else 1. */
export const loadsOfLine = (entry: { loads?: number }) => (typeof entry.loads === "number" ? entry.loads : 1);

/** Page loads in `page-loads.jsonl` after byte `from`, so a run counts only its own lines; null without a log. */
export function pageLoadsSince(outputDir: string, from = 0): number | null {
  const file = join(outputDir, PAGE_LOADS_FILE);
  if (!existsSync(file)) return null;
  return readFileSync(file)
    .subarray(from)
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .reduce((n, line) => n + loadsOfLine(JSON.parse(line) as { loads?: number }), 0);
}

/** Current size of `page-loads.jsonl` in bytes, 0 without a log. */
export function pageLoadLogSize(outputDir: string): number {
  const file = join(outputDir, PAGE_LOADS_FILE);
  return existsSync(file) ? statSync(file).size : 0;
}
