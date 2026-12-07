import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import { resolve } from "./elements";

/** How long the selected variant id must stay unchanged, with Add to Bag enabled, before the page counts as settled. */
export const SETTLE_QUIET_MS = 500;

/**
 * The variant id the product form will submit: the `id` field of the form that owns the visible
 * "add to bag" button. Shopify product forms post `id` to /cart/add, so this is what the cart receives.
 */
export function readSelectedVariant(page: Page): Promise<string> {
  return resolve(page, "add to bag").evaluate((b) => {
    const form = (b as HTMLButtonElement).form;
    const field = form && ((form.querySelector('[name="id"]') ?? document.querySelector(`[name="id"][form="${form.getAttribute("id")}"]`)) as HTMLInputElement | null);
    return field?.value ?? "";
  });
}

/**
 * Waits until the product form has re-rendered after an option change: the variant id moved off
 * `before` (or 5 s passed), then held one value for SETTLE_QUIET_MS while "add to bag" is enabled.
 */
export async function waitForVariantSettled(page: Page, before: string): Promise<{ id: string; ms: number; changed: boolean }> {
  const t0 = Date.now();
  const changed = await expect
    .poll(() => readSelectedVariant(page).catch(() => before), { timeout: 5000, intervals: [100] })
    .not.toBe(before)
    .then(
      () => true,
      () => false,
    );
  let last = "";
  let since = Date.now();
  await expect
    .poll(
      async () => {
        const id = await readSelectedVariant(page).catch(() => "");
        const enabled = await resolve(page, "add to bag").isEnabled().catch(() => false);
        const key = `${id}|${enabled}`;
        if (key !== last) {
          last = key;
          since = Date.now();
        }
        return enabled && id !== "" && Date.now() - since >= SETTLE_QUIET_MS;
      },
      { timeout: 10_000, intervals: [100], message: "product form never settled after the option change" },
    )
    .toBe(true);
  return { id: last.split("|")[0], ms: Date.now() - t0, changed };
}
