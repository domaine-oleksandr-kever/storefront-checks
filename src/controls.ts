/** Helpers for form controls that the filter and option steps share. */
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Accessible name of a form control, read the way a screen reader would: aria-labelledby, then its label. */
export function nameOf(control: Locator): Promise<string> {
  return control.evaluate((e) => {
    const by = e.getAttribute("aria-labelledby");
    const text = by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") : ((e as HTMLInputElement).labels?.[0]?.textContent ?? e.getAttribute("aria-label") ?? "");
    return text.replace(/\s+/g, " ").trim();
  });
}

/** Ticks a checkbox or radio. Themes often hide the real input and draw a label over it, so fall back to clicking that label. */
export async function choose(page: Page, control: Locator): Promise<void> {
  try {
    await control.check({ timeout: 3000 });
  } catch {
    const id = await control.getAttribute("id");
    if (!id) throw new Error("control is not clickable and has no id to find its label");
    await page.locator(`label[for="${id}"]`).filter({ visible: true }).first().click();
  }
  await expect(control).toBeChecked();
}

/** Re-targets a "first unchecked" locator at that exact element by id; a re-render would otherwise move it to the next one. */
export async function pin(page: Page, control: Locator): Promise<Locator> {
  const id = await control.getAttribute("id");
  return id ? page.locator(`[id="${id}"]`) : control;
}
