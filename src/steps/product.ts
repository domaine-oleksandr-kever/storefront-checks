import { createBdd } from "playwright-bdd";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../fixtures";
import { choose, nameOf, pin } from "../controls";
import { readSelectedVariant, waitForVariantSettled } from "../variant";

const { When, Then } = createBdd(test);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The first visible group in `main` whose accessible name starts with the option name, case-insensitively, followed by a word boundary. */
function optionGroup(page: Page, option: string): Locator {
  return page
    .locator("main")
    .getByRole("group", { name: new RegExp(`^${escape(option)}\\b`, "i") })
    .filter({ visible: true })
    .first();
}

When("I choose another value of option {string}", async ({ page, memory }, option: string) => {
  const radio = await pin(page, optionGroup(page, option).getByRole("radio", { checked: false }).first());
  memory.optionValue = await nameOf(radio).then((n) => n || radio.getAttribute("value").then((v) => v ?? ""));
  memory.optionName = option;
  const before = await readSelectedVariant(page).catch(() => "");
  await choose(page, radio);
  await waitForVariantSettled(page, before);
});

Then("the chosen option value is shown as selected", async ({ page, memory }) => {
  const group = optionGroup(page, String(memory.optionName));
  await expect(group.getByRole("radio", { name: new RegExp(escape(String(memory.optionValue)), "i") })).toBeChecked();
});
