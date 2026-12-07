/**
 * Lets a QA engineer follow a scenario: under `run --show` the element a step is about to click, fill or
 * check is outlined for a moment first; for the walkthrough each step ends with one screenshot with
 * the last acted-on element outlined. Only functional scenarios are watched, never the unlock, and
 * never a `/password` page. The outline is a separate overlay box that takes no pointer events, so it
 * never changes the element itself; it is removed before the action runs.
 */
import type { Locator, Page } from "@playwright/test";
import { DEFAULT_SLOW_MS, SHOW_ENV, SLOW_ENV, WALKTHROUGH_ENV } from "./run-args";

export const OVERLAY_ID = "storefront-checks-spotlight";
/** Steps after this many in one scenario get no screenshot. */
export const MAX_SHOTS_PER_SCENARIO = 40;

export const watch = {
  show: process.env[SHOW_ENV] === "1",
  walkthrough: process.env[WALKTHROUGH_ENV] === "1",
  slowMs: process.env[SLOW_ENV] !== undefined ? Number(process.env[SLOW_ENV]) : DEFAULT_SLOW_MS,
};
export const watching = () => watch.show || watch.walkthrough;

/** What the current step acted on and observed; `active` only while a functional scenario runs. */
export const state: { active: boolean; last: Locator | null; observed: string | null } = { active: false, last: null, observed: null };

export const onPasswordPage = (page: Page) => {
  try {
    return new URL(page.url()).pathname.replace(/\/+$/, "") === "/password";
  } catch {
    return false;
  }
};

/** Draws the overlay over the locator's first match; false when nothing is on screen to outline. Never throws. */
export async function drawOutline(locator: Locator): Promise<boolean> {
  try {
    const box = await locator.boundingBox({ timeout: 500 });
    if (!box) return false;
    await locator.page().evaluate(
      ({ id, b }) => {
        document.getElementById(id)?.remove();
        const d = document.createElement("div");
        d.id = id;
        d.setAttribute("aria-hidden", "true");
        d.style.cssText = `position:fixed;left:${b.x - 4}px;top:${b.y - 4}px;width:${b.width + 8}px;height:${b.height + 8}px;outline:3px solid #e0115f;box-shadow:0 0 0 9999px rgba(0,0,0,.08);border-radius:4px;pointer-events:none;z-index:2147483647`;
        document.documentElement.appendChild(d);
      },
      { id: OVERLAY_ID, b: box },
    );
    return true;
  } catch {
    return false;
  }
}

/** Removes the overlay; never throws. */
export async function clearOutline(page: Page): Promise<void> {
  await page.evaluate((id) => document.getElementById(id)?.remove(), OVERLAY_ID).catch(() => undefined);
}

/** Before an action or assertion: remember the element and, under `--show`, outline it and pause. */
export async function spotlight(locator: Locator): Promise<void> {
  if (!state.active) return;
  state.last = locator;
  if (!watch.show || onPasswordPage(locator.page())) return;
  try {
    if (await drawOutline(locator)) await new Promise((r) => setTimeout(r, watch.slowMs));
  } finally {
    await clearOutline(locator.page());
  }
}

/** The element's value or text, short, as the walkthrough shows it beside an assertion; never throws. */
export async function observedText(locator: Locator): Promise<string> {
  const text = await locator
    .evaluate((el) => {
      const v = (el as HTMLInputElement).value;
      return typeof v === "string" && v !== "" ? `value "${v}"` : ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim();
    }, null, { timeout: 500 })
    .catch(() => null);
  if (text === null) return "no matching element on the page";
  return text ? `shows: ${text.slice(0, 120)}${text.length > 120 ? "…" : ""}` : "shown, without text";
}

const ACTIONS = ["click", "dblclick", "fill", "press", "pressSequentially", "type", "check", "uncheck", "setChecked", "selectOption", "tap", "hover"] as const;
let patched = false;

/** Makes every locator action spotlight its element first. Patched once per worker; inert while `state.active` is false. */
export function patchLocatorActions(sample: Locator): void {
  if (patched) return;
  patched = true;
  const proto = Object.getPrototypeOf(sample) as Record<string, unknown>;
  for (const name of ACTIONS) {
    const original = proto[name];
    if (typeof original !== "function") continue;
    proto[name] = async function (this: Locator, ...args: unknown[]) {
      await spotlight(this);
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
}

// Playwright's bundled client renames its classes, so a locator is recognised by its methods.
const isLocator = (x: unknown): x is Locator => typeof x === "object" && x !== null && ["boundingBox", "page", "first", "evaluate"].every((m) => typeof (x as Record<string, unknown>)[m] === "function");

/** Wraps an `expect(...)` result for a locator so each matcher spotlights the element and records what was observed. */
export function watchedMatchers<T extends object>(matchers: T, actual: unknown): T {
  if (!isLocator(actual)) return matchers;
  return new Proxy(matchers, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (key === "not" && typeof value === "object" && value !== null) return watchedMatchers(value, actual);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await spotlight(actual);
        try {
          const out = await (value as (...a: unknown[]) => unknown).apply(target, args);
          if (state.active) state.observed = await observedText(actual);
          return out;
        } catch (e) {
          if (state.active) state.observed = null;
          throw e;
        }
      };
    },
  });
}
