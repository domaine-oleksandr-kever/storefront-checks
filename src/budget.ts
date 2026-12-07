/**
 * The local page-open budget: how many pages this machine opened on the store in the last ten
 * minutes and in the current work session. A session starts at the first command after
 * SESSION_GAP_MS without any, or with `budget --reset`; the log of the session before it moves to
 * `page-loads.previous.jsonl`, so `page-loads.jsonl` never mixes days. State: `<outputDir>/session.json`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadsOfLine, PAGE_LOADS_FILE } from "./session";

export const SESSION_GAP_MS = 30 * 60_000;
export const RECENT_MS = 10 * 60_000;
export const SESSION_FILE = "session.json";
export const PREVIOUS_LOG = "page-loads.previous.jsonl";

type Session = { start: number; last: number };

function read(outputDir: string): Session | null {
  try {
    const s = JSON.parse(readFileSync(join(outputDir, SESSION_FILE), "utf8")) as Session;
    return typeof s.start === "number" && typeof s.last === "number" ? s : null;
  } catch {
    return null;
  }
}

/** Records a command at `now`; starts a new session (and sets the old log aside) after a gap, or when `reset`. Returns the session. */
export function touchSession(outputDir: string, now: number, reset = false): Session & { started: boolean } {
  const old = read(outputDir);
  const started = reset || !old || now - old.last > SESSION_GAP_MS;
  const session = { start: started ? now : old.start, last: now };
  mkdirSync(outputDir, { recursive: true });
  const log = join(outputDir, PAGE_LOADS_FILE);
  if (started && existsSync(log)) renameSync(log, join(outputDir, PREVIOUS_LOG));
  writeFileSync(join(outputDir, SESSION_FILE), JSON.stringify(session));
  return { ...session, started };
}

/** Page opens logged at or after `since` (ms). */
export function opensSince(outputDir: string, since: number): number {
  const file = join(outputDir, PAGE_LOADS_FILE);
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { at?: string; loads?: number })
    .filter((e) => e.at !== undefined && Date.parse(e.at) >= since)
    .reduce((n, e) => n + loadsOfLine(e), 0);
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** The lines `budget` prints. */
export function budgetLines(outputDir: string, now: number, session: Session & { started: boolean }): string[] {
  const minutes = Math.round((now - session.start) / 60_000);
  return [
    `storefront-checks: page opens in the last 10 minutes: ${opensSince(outputDir, now - RECENT_MS)}`,
    `storefront-checks: page opens this session: ${opensSince(outputDir, session.start)} (started ${clock(session.start)} UTC, ${session.started ? "just now" : `${minutes} min ago`})`,
    "storefront-checks: a session starts at the first command after 30 minutes without any; budget --reset starts one now.",
  ];
}

/** Records that a command just ended, keeping the session's start, so a long run does not look like a gap. */
export function markActivity(outputDir: string, now: number): void {
  const old = read(outputDir);
  if (old) writeFileSync(join(outputDir, SESSION_FILE), JSON.stringify({ start: old.start, last: now }));
}
