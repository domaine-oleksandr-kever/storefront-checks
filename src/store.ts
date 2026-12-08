/** Shopify storefront helpers: theme-pinned URLs, polite navigation, "could not check" detection, overlays. */
import { errors, type Page, type Response } from "@playwright/test";
import { project, elementMap } from "./project";
import { resolve } from "./elements";
import { BLOCKED_STATUSES, CHALLENGE_TEXT, blocksOf } from "./blocks";
import { redact, signatureSecrets, signedGet } from "./crawler";
import { missingMessage } from "./password";
import { rememberThemeName } from "./theme";

export { BLOCKED_STATUSES, CHALLENGE_TEXT };
/** How long one page open may take to reach DOMContentLoaded; a timed-out open is retried once. */
export const NAV_TIMEOUT_MS = 15_000;
const SHOPIFY_PREVIEW_BAR = "#PBarNextFrameWrapper";
/** After a click or submit, how long a main-frame navigation may take to start and still be waited for. */
export const NAV_START_WINDOW_MS = 2_000;

/** Marks a result that says nothing about the theme: the storefront refused or challenged the runner. */
export class CouldNotCheck extends Error {
  constructor(why: string) {
    super(`COULD NOT CHECK: ${why}`);
  }
}

/** Absolute storefront URL pinned to the theme under test, or to `themeId`; null leaves it unpinned (the published theme). */
export function url(path = "/", themeId: string | null = project.themeId): string {
  const u = new URL(path, project.origin);
  if (themeId !== null) u.searchParams.set("preview_theme_id", themeId);
  return u.toString();
}

const opened = new WeakSet<Page>();

/** The pause before a page open: longer before a test's first one, so scenarios do not arrive back to back. */
export async function pauseBeforeOpen(page: Page): Promise<void> {
  await page.waitForTimeout(opened.has(page) ? project.pauseBetweenPagesMs : project.pauseBetweenScenariosMs);
  opened.add(page);
}

/**
 * The only way checks navigate: pause, open the pinned URL, and stop on a refusal or a challenge
 * page. Waits for DOMContentLoaded rather than "load", retrying a timed-out open once.
 */
export async function goto(page: Page, path: string, themeId: string | null = project.themeId): Promise<Response | null> {
  let res: Response | null = null;
  for (let attempt = 1; ; attempt++) {
    await pauseBeforeOpen(page);
    try {
      res = await page.goto(url(path, themeId), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
      break;
    } catch (e) {
      if (!(e instanceof errors.TimeoutError)) throw e;
      if (attempt === 2) throw new CouldNotCheck(`storefront did not load ${path} within ${NAV_TIMEOUT_MS / 1000} s, twice`);
    }
  }
  // Theme scripts attach after "load"; acting earlier clicks controls that do nothing yet. Slow third-party scripts can hold "load" back forever, so not reaching it is ignored.
  await page.waitForLoadState("load", { timeout: project.loadWaitMs }).catch(() => undefined);
  const status = res?.status();
  if (status !== undefined && BLOCKED_STATUSES.includes(status)) {
    throw new CouldNotCheck(`storefront answered ${status} for ${path}`);
  }
  if (CHALLENGE_TEXT.test(await page.title())) throw new CouldNotCheck(`storefront showed a challenge page for ${path}`);
  return res;
}

export type ThemeInfo = { id: number; name: string; role: string } | null;

export function readTheme(page: Page): Promise<ThemeInfo> {
  return page.evaluate(() => {
    const t = (window as unknown as { Shopify?: { theme?: { id: number; name: string; role: string } } }).Shopify?.theme;
    return t ? { id: t.id, name: t.name, role: t.role } : null;
  });
}

export function hiddenSelectors(): string[] {
  return [SHOPIFY_PREVIEW_BAR, ...(elementMap.overlays?.hide ?? [])];
}

/**
 * Clicks each `overlays.dismiss` element that shows up within a few seconds (a region popup's close
 * button, say), then hides the preview bar and every `overlays.hide` selector.
 */
export async function dismissOverlays(page: Page): Promise<void> {
  await Promise.all(
    (elementMap.overlays?.dismiss ?? []).map(async (name) => {
      const button = resolve(page, name);
      try {
        await button.waitFor({ state: "visible", timeout: 5000 });
        await button.click();
        await button.waitFor({ state: "hidden" });
      } catch {
        // It did not appear on this page load.
      }
    }),
  );
  await page.addStyleTag({ content: `${hiddenSelectors().join(", ")} { display: none !important; }` });
}

/**
 * Opens `path` on the pinned theme, unlocking the password page first if the storefront asks for
 * it, and confirms the storefront serves the theme under test. With a valid session cookie this is
 * one page open. Returns whether the password had to be typed.
 */
export async function unlock(page: Page, path = "/"): Promise<boolean> {
  const typed = await openUnlocked(page, path);
  const theme = await readTheme(page);
  if (String(theme?.id) !== project.themeId) throw new CouldNotCheck(`storefront served theme ${theme?.id ?? "unknown"}, expected ${project.themeId}`);
  // Cheap cache for `theme --show`; a CI checkout's file is never read for the theme, so it is not written there.
  if (project.environment === "local" && theme?.name) {
    try {
      rememberThemeName(project.root, project.origin, String(theme.id), theme.name);
    } catch {
      // A name cache must never fail a run.
    }
  }
  return typed;
}

/**
 * Every way a theme is known to mark the storefront password field. Shopify's own templates render
 * it as type="password" or, in older themes, type="text"; custom themes name it by name, id,
 * autocomplete, placeholder or aria-label instead of a visible label.
 */
export const PASSWORD_FIELD_SELECTORS = [
  'input[type="password" i]',
  'input[name*="password" i]',
  'input[id*="password" i]',
  'input[autocomplete="current-password" i]',
  'input[placeholder*="password" i]',
  'input[aria-label*="password" i]',
  // Last resort: the one text-like field inside the form that posts to /password. The "notify me"
  // signup form on the same page posts elsewhere, and email fields are excluded in case it does not.
  'form[action*="/password" i] input:not([type="hidden" i]):not([type="submit" i]):not([type="button" i]):not([type="email" i]):not([type="checkbox" i]):not([type="radio" i])',
];

/** The visible storefront password input, however the theme marks it. */
export function passwordField(page: Page) {
  const bySelector = page.locator(PASSWORD_FIELD_SELECTORS.join(", "));
  return page
    .getByRole("textbox", { name: /password/i })
    .or(page.getByLabel(/password/i))
    .or(bySelector)
    .locator("visible=true")
    .first();
}

/**
 * Opens `path` pinned to `themeId` (null: unpinned), typing the password if the storefront asks
 * for it, without checking which theme is served. Never lets an error that could quote the
 * password escape.
 */
export async function openUnlocked(page: Page, path = "/", themeId: string | null = project.themeId): Promise<boolean> {
  const password = process.env[project.passwordEnv];
  if (!password) throw new CouldNotCheck(missingMessage(project));
  const onPasswordPage = () => new URL(page.url()).pathname === "/password";
  await goto(page, path, themeId);
  const typed = onPasswordPage();
  if (typed) {
    try {
      // Themes mark the field as type="password" or type="text", labelled or not; see passwordField.
      const field = passwordField(page);
      await field.fill(password);
      await Promise.all([page.waitForURL((u) => u.pathname !== "/password", { timeout: 15_000, waitUntil: "domcontentloaded" }), field.press("Enter")]);
    } catch {
      throw new CouldNotCheck("the storefront password was not accepted");
    }
    // The redirect to /password dropped the preview parameter, so reopen the pinned URL.
    await goto(page, path, themeId);
  }
  if (onPasswordPage()) throw new Error("storefront still showed the password page after unlocking");
  return typed;
}

/**
 * Runs a click or submit, then, if it starts a main-frame navigation within NAV_START_WINDOW_MS,
 * waits for the new document's DOMContentLoaded and the usual load wait, so the next step's
 * assertion timer starts on the new page rather than on the old one.
 */
export async function settleAfter(page: Page, action: () => Promise<unknown>): Promise<void> {
  let started = false;
  const onRequest = (r: { isNavigationRequest(): boolean; frame(): unknown }) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) started = true;
  };
  page.on("request", onRequest);
  try {
    const loaded = page.waitForEvent("domcontentloaded", { timeout: NAV_START_WINDOW_MS + NAV_TIMEOUT_MS }).catch(() => undefined);
    await action();
    const deadline = Date.now() + NAV_START_WINDOW_MS;
    while (!started && Date.now() < deadline) await page.waitForTimeout(100);
    if (!started) return;
    await loaded;
    await page.waitForLoadState("load", { timeout: project.loadWaitMs }).catch(() => undefined);
  } finally {
    page.off("request", onRequest);
  }
}

export async function readCart<T>(page: Page): Promise<T> {
  // page.request bypasses the page, so the fixture's response listener never sees this read.
  let res;
  try {
    res = await signedGet(page.context(), page.request, url("/cart.js"));
  } catch (e) {
    // A request context's call log lists the request headers, so its error is passed on redacted.
    throw new Error(redact(e instanceof Error ? e.message : String(e), signatureSecrets(project.crawlerSignature)));
  }
  if (BLOCKED_STATUSES.includes(res.status())) {
    blocksOf(page.context()).push({ status: res.status(), path: "/cart.js" });
    throw new CouldNotCheck(`the store answered HTTP ${res.status()} on /cart.js`);
  }
  return res.json() as Promise<T>;
}
