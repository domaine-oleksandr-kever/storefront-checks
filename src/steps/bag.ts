import { createBdd } from "playwright-bdd";
import type { Locator, Page, Request } from "@playwright/test";
import { test, expect, type Memory } from "../fixtures";
import { resolve } from "../elements";
import { readCart } from "../store";
import { project } from "../project";
import { readSelectedVariant } from "../variant";

const { When, Then } = createBdd(test);
const BAG_TIMEOUT = 15_000;

/** Variant id and quantity a /cart/add request carried, whatever body format the theme posts. */
function parseAddRequest(req: Request): { id: string; quantity: number } {
  const body = req.postData() ?? "";
  try {
    const j = JSON.parse(body) as { id?: string | number; quantity?: number; items?: { id: string | number; quantity?: number }[] };
    const item = j.items?.[0] ?? j;
    return { id: String(item.id ?? ""), quantity: Number(item.quantity ?? 1) };
  } catch {
    const part = (name: string) => body.match(new RegExp(`name="${name}"\\r?\\n\\r?\\n([^\\r\\n]*)`))?.[1];
    if (part("id") !== undefined) return { id: part("id") ?? "", quantity: Number(part("quantity") ?? 1) };
    const form = new URLSearchParams(body);
    return { id: form.get("id") ?? "", quantity: Number(form.get("quantity") ?? 1) };
  }
}

/** The bag line for the remembered variant: the nearest ancestor of its "bag line remove button" that also holds a product link. */
function bagLine(page: Page, memory: Memory): Locator {
  return resolve(page, "bag line remove button", memory).locator("xpath=ancestor::*[.//a[contains(@href,'/products/')]][1]");
}

/**
 * Why the shopper cannot see the remembered variant's line, or "" when they can: the "bag panel" is
 * visible and its "bag line remove button" is visible inside it. Containment follows the flattened
 * tree (slots and shadow hosts), so a line slotted into a drawer's shadow-DOM dialog counts.
 */
async function lineNotShown(page: Page, memory: Memory): Promise<string> {
  const panel = resolve(page, "bag panel");
  if (!(await panel.isVisible())) return "the bag panel is not open";
  const button = resolve(page, "bag line remove button", memory);
  if (!(await button.isVisible())) return `no visible bag line for variant ${memory.addedVariantId}`;
  const box = await panel.elementHandle({ timeout: 1000 }).catch(() => null);
  const inside =
    box !== null &&
    (await button
      .evaluate((b, p) => {
        for (let n: Node | null = b; n; n = (n as Element).assignedSlot ?? n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === p) return true;
        return false;
      }, box)
      .catch(() => false));
  return inside ? "" : `the line for variant ${memory.addedVariantId} is not inside the open bag panel`;
}

async function expectLineShown(page: Page, memory: Memory, timeout: number): Promise<void> {
  await expect.poll(() => lineNotShown(page, memory), { timeout, message: `the shopper cannot see a bag line for variant ${memory.addedVariantId}` }).toBe("");
}

When("I remember the selected variant", async ({ page, memory }) => {
  memory.rememberedVariant = await readSelectedVariant(page);
  expect(memory.rememberedVariant, "product form has no variant id").toMatch(/^\d+$/);
});

Then("the selected variant is different from the remembered one", async ({ page, memory }) => {
  const now = await readSelectedVariant(page);
  expect(now).toMatch(/^\d+$/);
  expect(now).not.toBe(String(memory.rememberedVariant));
});

When("I set the quantity to {int}", async ({ page }, qty: number) => {
  const field = resolve(page, "quantity field");
  if (await field.isEditable()) {
    await field.fill(String(qty));
    await field.press("Tab");
  } else {
    for (let i = Number(await field.inputValue()); i < qty; i++) await resolve(page, "increase quantity").click();
  }
  await expect(field).toHaveValue(String(qty));
});

When("I add the product to the bag", async ({ page, memory }) => {
  memory.pageVariant = await readSelectedVariant(page);
  memory.productTitle = ((await resolve(page, "product title").textContent()) ?? "").trim();
  const requestSeen = page.waitForRequest((r) => r.method() === "POST" && /\/cart\/add/.test(r.url()), { timeout: BAG_TIMEOUT });
  await resolve(page, "add to bag").click();
  const req = await requestSeen;
  const sent = parseAddRequest(req);
  const res = await req.response();
  memory.addedVariantId = sent.id;
  memory.addedQuantity = sent.quantity;
  expect(res?.ok(), `cart add was refused (HTTP ${res?.status() ?? "no response"})`).toBe(true);
  expect(sent.id, "request variant differs from the id the page showed").toBe(String(memory.pageVariant));
});

Then("the bag panel is open", async ({ page }) => {
  await expect(resolve(page, "bag panel")).toBeVisible({ timeout: BAG_TIMEOUT });
});

When("I close the bag panel", async ({ page }) => {
  await page.keyboard.press("Escape");
  await expect(resolve(page, "bag panel")).toBeHidden({ timeout: 5000 });
});

Then("the bag shows the added product", async ({ page, memory }) => {
  await expectLineShown(page, memory, BAG_TIMEOUT);
  const title = new RegExp(String(memory.productTitle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  await expect(bagLine(page, memory).getByRole("link", { name: title }).filter({ visible: true }).first(), "bag line has no visible link with the product title").toBeVisible();
});

Then("the bag shows the added product with quantity {int}", async ({ page, memory }, qty: number) => {
  await expectLineShown(page, memory, BAG_TIMEOUT);
  await expect(bagLine(page, memory).getByRole("spinbutton").first()).toHaveValue(String(qty), { timeout: BAG_TIMEOUT });
});

Then("the bag shows variant {string}", async ({ page, memory }, id: string) => {
  memory.addedVariantId = id;
  await expectLineShown(page, memory, 5000);
});

Then("the store's cart contains the added product", async ({ page, memory }) => {
  type Item = { variant_id: number; quantity: number; final_line_price: number };
  const cart = await readCart<{ items: Item[] }>(page);
  const lines = project.ignoreZeroPriceCartLines ? cart.items.filter((i) => i.final_line_price > 0) : cart.items;
  const mine = lines.find((i) => String(i.variant_id) === String(memory.addedVariantId));
  expect(mine, `cart.js has no line for variant ${memory.addedVariantId}`).toBeTruthy();
  expect(mine?.quantity).toBe(Number(memory.addedQuantity));
});
