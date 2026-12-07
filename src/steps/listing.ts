import { createBdd } from "playwright-bdd";
import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures";
import { resolve, resolveAll, optionLabel } from "../elements";
import { choose, nameOf, pin } from "../controls";

const { When, Then } = createBdd(test);
const UPDATE_TIMEOUT = 20_000;
/** How many prices the sort step compares to tell that the list re-ordered. */
const SORT_SAMPLE = 6;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** First whole number in the "product count" element, which the theme updates in place. */
async function readCount(page: Page): Promise<number | null> {
  const text = (await resolve(page, "product count").textContent({ timeout: 2000 }).catch(() => null)) ?? "";
  const m = text.match(/\d[\d,]*/);
  return m ? Number(m[0].replace(/,/g, "")) : null;
}

/** Lowest amount in a price block: the sale price when there is one, since the struck-through price sits beside it. */
function lowestPrice(text: string): number | null {
  const all = [...text.matchAll(/\p{Sc}\s*([\d,]+(?:\.\d+)?)/gu)].map((m) => Number(m[1].replace(/,/g, "")));
  return all.length ? Math.min(...all) : null;
}

/** How long the first prices must hold still before the list counts as rendered. */
const LIST_QUIET_MS = 1000;

/** Prices of the "product card price" elements in page order; cards without a readable price (placeholders) are left out. */
async function pricesNow(page: Page): Promise<number[]> {
  const texts = await resolveAll(page, "product card price").allTextContents();
  return texts.map(lowestPrice).filter((p): p is number => p !== null);
}

/**
 * The first `n` prices once the list has rendered them and held still for LIST_QUIET_MS. While
 * fewer than `n` are priced it scrolls the last price into view (or the window down), since many
 * listings render cards only as they near the viewport. Returns what it has after `timeout`.
 */
async function settledPrices(page: Page, n: number, timeout: number): Promise<number[]> {
  const end = Date.now() + timeout;
  let last = "";
  let since = Date.now();
  let prices: number[] = [];
  while (Date.now() < end) {
    prices = (await pricesNow(page).catch(() => [])).slice(0, n);
    const key = prices.join(",");
    if (key !== last) {
      last = key;
      since = Date.now();
    } else if (prices.length >= n && Date.now() - since >= LIST_QUIET_MS) return prices;
    if (prices.length < n) {
      const scrolled = await resolveAll(page, "product card price")
        .last()
        .scrollIntoViewIfNeeded({ timeout: 1000 })
        .then(
          () => true,
          () => false,
        );
      if (!scrolled || prices.length > 0) await page.mouse.wheel(0, 600);
    }
    await page.waitForTimeout(250);
  }
  return prices;
}

When("I remember the product count", async ({ page, memory }) => {
  await expect.poll(() => readCount(page), { timeout: UPDATE_TIMEOUT, message: "product count never showed a number" }).not.toBeNull();
  memory.count = (await readCount(page)) as number;
});

When("I apply the first available value of filter {string}", async ({ page, memory }, filter: string) => {
  const panel = resolve(page, "filters panel");
  const facet = panel
    .getByRole("group")
    .filter({ has: page.getByText(filter, { exact: true }) })
    .first();
  const title = facet.getByText(filter, { exact: true }).first();
  // Facets can render after the page loads; wait for their inputs before deciding whether the group is collapsed.
  await facet.locator("input[type=checkbox]").first().waitFor({ state: "attached", timeout: UPDATE_TIMEOUT });
  const boxes = facet.getByRole("checkbox", { checked: false }).and(page.locator(":enabled"));
  if (!(await boxes.first().isVisible())) await title.click();
  const box = await pin(page, boxes.filter({ visible: true }).first());
  const label = await nameOf(box);
  const m = label.match(/^(.*?)\s*\((\d+)\)$/);
  memory.filterValue = m ? m[1] : label;
  if (m) memory.filterCount = Number(m[2]);
  await choose(page, box);
});

Then("the product count changes and is not zero", async ({ page, memory }) => {
  const before = memory.count;
  await expect
    .poll(
      async () => {
        const c = await readCount(page);
        return c !== null && c !== before && c > 0;
      },
      { timeout: UPDATE_TIMEOUT, message: `product count stayed at ${before} or reached zero` },
    )
    .toBe(true);
  if (memory.filterCount !== undefined) expect(await readCount(page), "count should match the number shown beside the filter value").toBe(memory.filterCount);
});

Then("the product count returns to the remembered value", async ({ page, memory }) => {
  await expect.poll(() => readCount(page), { timeout: UPDATE_TIMEOUT, message: "product count did not return" }).toBe(memory.count);
});

When("I sort the list by {string}", async ({ page }, choice: string) => {
  const before = (await settledPrices(page, SORT_SAMPLE, 5000)).join(",");
  const control = resolve(page, "sort control");
  const label = optionLabel(choice);
  if ((await control.evaluate((e) => e.tagName)) === "SELECT") {
    await control.selectOption({ label });
  } else {
    await control.click();
    await page
      .getByRole("option", { name: new RegExp(`^\\s*${escape(label)}\\s*$`, "i") })
      .filter({ visible: true })
      .first()
      .click();
  }
  await expect(resolve(page, "sort control")).toContainText(label, { timeout: UPDATE_TIMEOUT });
  // The list may not change at all (already in that order), so a timeout here is not a failure.
  await expect
    .poll(async () => (await pricesNow(page).catch(() => [])).slice(0, SORT_SAMPLE).join(","), { timeout: 5000, intervals: [250] })
    .not.toBe(before)
    .catch(() => undefined);
});

Then("the first {int} product prices are in ascending order", async ({ page }, n: number) => {
  const prices = await settledPrices(page, n, UPDATE_TIMEOUT);
  expect(prices.length, `found ${prices.length} priced cards, needed ${n}`).toBeGreaterThanOrEqual(n);
  const sorted = [...prices].sort((a, b) => a - b);
  expect(prices.join(", "), `out of order: the first ${n} prices are not ascending`).toBe(sorted.join(", "));
});
