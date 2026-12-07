/**
 * Store refusals seen during a scenario: 403 and 429 answers from the store's own host, and
 * challenge pages reached after a click. Pure helpers, so they load without a project.
 */

export const BLOCKED_STATUSES = [403, 429];
export const CHALLENGE_TEXT = /captcha|verify you are human|checking your browser|connection needs to be verified|connection denied|just a moment/i;
/** Annotation type the fixture writes and the summary reads. */
export const BLOCK_ANNOTATION = "storefront-checks:blocked";

export type Block = { status: number | "challenge"; path: string; retryAfter?: string };

const seen = new WeakMap<object, Block[]>();
/** The refusals recorded for one browser context (or any key) during the current test. */
export function blocksOf(key: object): Block[] {
  let list = seen.get(key);
  if (!list) seen.set(key, (list = []));
  return list;
}

const LOCALE = /^\/[a-z]{2}(-[a-z]{2,4})?(?=\/|$)/i;
/** Path without a locale prefix (`/fr`, `/en-ca`) or a trailing slash. */
function barePath(path: string): string {
  return path.replace(LOCALE, "").replace(/\/+$/, "") || "/";
}
const productHandle = (path: string) => barePath(path).match(/^\/(?:collections\/[^/]+\/)?products\/([^/.?]+)/)?.[1];

/**
 * Whether a refused request is one a step depends on: the main-frame document, a cart endpoint, or a
 * section or product fetch for the page under test (`pageUrl`, the main frame's URL). Paths must
 * start with the endpoint, after an optional locale prefix, so analytics paths that merely contain
 * `/products/` do not count, nor do recommendation widgets fetching other products.
 */
export function stepDependsOn(requestUrl: string, isMainNavigation: boolean, pageUrl = ""): boolean {
  if (isMainNavigation) return true;
  const u = new URL(requestUrl);
  const path = barePath(u.pathname);
  if (/^\/cart(\.js|\/|$)/.test(path)) return true;
  if (path.startsWith("/recommendations")) return false;
  let page = "";
  try {
    page = barePath(new URL(pageUrl).pathname);
  } catch {
    // No page yet.
  }
  const sections = u.searchParams.has("sections") || u.searchParams.has("section_id");
  if (page && path === page) return true;
  if (sections && path === "/") return true;
  const handle = productHandle(path);
  if (!handle) return false;
  const pageHandle = productHandle(page);
  // On a listing, a product fetch is a quick add or quick view the step asked for.
  return pageHandle ? handle === pageHandle : (!!page && /\.js(on)?$/.test(path)) || sections;
}

export type RefusedPath = { status: number | "challenge"; path: string; count: number };
/** Refusals grouped by status and path (no query string), most frequent first. */
export function groupBlocks(blocks: Block[]): RefusedPath[] {
  const counts = new Map<string, RefusedPath>();
  for (const b of blocks) {
    const key = `${b.status} ${b.path}`;
    const entry = counts.get(key) ?? { status: b.status, path: b.path, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((x, y) => y.count - x.count);
}

const MAX_LISTED = 5;
const shortPath = (p: string) => (p.length > 80 ? `${p.slice(0, 79)}…` : p);

/** One message for a scenario's refusals: the top paths with counts, then how many more, then the other refused requests. */
export function describeBlocks(blocks: Block[], other = 0): string {
  const grouped = groupBlocks(blocks);
  const parts = grouped.slice(0, MAX_LISTED).map(({ status, path, count }) => `${status === "challenge" ? `a challenge page at ${shortPath(path)}` : `HTTP ${status} on ${shortPath(path)}`} (${count} time${count === 1 ? "" : "s"})`);
  if (grouped.length > MAX_LISTED) parts.push(`and ${grouped.length - MAX_LISTED} more`);
  const rest = other ? `; and ${other} other request${other === 1 ? "" : "s"} no step depends on` : "";
  return `COULD NOT CHECK: the store refused requests this scenario depends on: ${parts.join(", ")}${rest}`;
}

/** A main-frame document response of a scenario: the path without its query; `themePin` when the URL pinned the theme (`preview_theme_id`). */
export type DocumentResponse = { path: string; status: number; signed: boolean; themePin?: true };

export function documentOf(url: string, status: number, signed: boolean): DocumentResponse {
  const u = new URL(url);
  return { path: u.pathname, status, signed, ...(u.searchParams.has("preview_theme_id") ? { themePin: true as const } : {}) };
}
/** Text of the platform's generic error page. */
export const STORE_ERROR_PAGE_TEXT = /there was a problem loading this website|try refreshing the page/i;
export const DOCUMENTS_ANNOTATION = "storefront-checks:documents";
export const STORE_ERRORS_ANNOTATION = "storefront-checks:store-errors";
export const ERROR_PAGE_ANNOTATION = "storefront-checks:error-page";

export function errorPageMessage(status: number | undefined): string {
  return `the store answered with its error page (HTTP ${status ?? "status unknown"})`;
}

/** The redirect from a theme-pinned URL to the plain one, which every pinned page open makes; older results carry the pin in the path. */
export const isThemePinRedirect = (d: DocumentResponse) => d.status >= 300 && d.status < 400 && (d.themePin === true || /[?&]preview_theme_id=/.test(d.path));

/** The last three documents other than theme-pin redirects, one short line. */
export function describeDocuments(all: DocumentResponse[]): string {
  const docs = all.filter((d) => !isThemePinRedirect(d));
  const last = docs.slice(-3).map((d) => `${shortPath(d.path)} HTTP ${d.status} ${d.signed ? "signed" : "unsigned"}`);
  return last.length ? `documents loaded${docs.length > 3 ? ` (last 3 of ${docs.length})` : ""}: ${last.join(", ")}` : "";
}

/**
 * The row message for a failure the store caused with a server error: one sentence naming the page
 * (or request) and status, and at most one more. Undefined when the store answered no 500 or above.
 */
export function storeErrorLead(docs: DocumentResponse[], errors: RefusedPath[], errorPage: boolean): string | undefined {
  const doc = [...docs].reverse().find((d) => d.status >= 500);
  const page = errorPage ? " It showed the platform's generic error page." : "";
  if (doc) return `The store answered the page \`${doc.path.split("?")[0]}\` with a server error (HTTP ${doc.status}).${page}`;
  const [first, ...rest] = errors;
  if (first) {
    const others = rest.reduce((n, e) => n + e.count, 0) + first.count - 1;
    return `The store answered a request to \`${first.path}\` with a server error (HTTP ${first.status}).${others ? ` ${others} other request${others === 1 ? "" : "s"} got a server error too.` : page}`;
  }
  return errorPage ? "The page showed the platform's generic error page." : undefined;
}

/** Store-host answers of 500 or more, grouped like refusals. */
export function describeStoreErrors(errors: RefusedPath[]): string {
  if (!errors.length) return "";
  const parts = errors.slice(0, MAX_LISTED).map(({ status, path, count }) => `HTTP ${status} on ${shortPath(path)} (${count} time${count === 1 ? "" : "s"})`);
  if (errors.length > MAX_LISTED) parts.push(`and ${errors.length - MAX_LISTED} more`);
  return `store errors: ${parts.join(", ")}`;
}

/** Annotation carrying the values a scenario remembered, as JSON; the summary copies it into results.json. */
export const OBSERVED_ANNOTATION = "storefront-checks:observed";
export const REFUSALS_ANNOTATION = "storefront-checks:refusals";
export const BACKOFF_ANNOTATION = "storefront-checks:backoff";
/** JSON `{ requests: RefusedPath[], other }`: the full list for one attempt; the summary copies it into results.json. */
export const REFUSED_LIST_ANNOTATION = "storefront-checks:refused-requests";
export const STOPPED_ANNOTATION = "storefront-checks:stopped";
export const NOT_RETRIED_ANNOTATION = "storefront-checks:not-retried";
/** How a retry that opened no page names itself in the log and its error-context.md. */
export const NOT_RETRIED_TEXT = "(not retried: same error)";
/** JSON list of `host path` redirect hops to another host that carried the signature ("browser" transport). */
export const CARRIED_HOPS_ANNOTATION = "storefront-checks:carried-hops";
export const MAX_BACKOFF_MS = 120_000;

/** How long to back off: the store's Retry-After (seconds or an HTTP date) if given, else the configured wait, capped. */
export function backoffMs(retryAfter: string | undefined, fallbackMs: number, now = Date.now()): number {
  let ms = fallbackMs;
  const v = retryAfter?.trim();
  if (v && /^\d+$/.test(v)) ms = Number(v) * 1000;
  else if (v && !Number.isNaN(Date.parse(v))) ms = Math.max(0, Date.parse(v) - now);
  return Math.min(ms, MAX_BACKOFF_MS);
}

/**
 * Shared across tests of one run (in a file, because Playwright restarts the worker after a failure).
 * `backoffMs` is waited in full by the next test before it opens a page, so the restart time is not subtracted.
 */
export type RunState = { backoffMs?: number; stopped?: boolean };
/** What a failed first attempt leaves for its retry. */
export type Attempt = { blocked: true } | { blocked: false; message: string };
export type StartStep = { kind: "stop" } | { kind: "repeat-failure"; message: string } | { kind: "run"; waitMs: number };

/**
 * What a test does before it starts. Only a first attempt refused by the store is retried; a retry
 * of any other failure repeats that failure without opening a page.
 */
export function startStep(retry: number, state: RunState, previous: Attempt | undefined): StartStep {
  if (state.stopped) return { kind: "stop" };
  // The saved message already starts with "Error: ", and throwing it again would add a second one.
  if (retry > 0 && previous && !previous.blocked) return { kind: "repeat-failure", message: previous.message.replace(/^(Error: )+/, "") };
  return { kind: "run", waitMs: state.backoffMs ?? 0 };
}
