import { createBdd } from "playwright-bdd";
import { test, expect, type Memory } from "../fixtures";
import { state as spotlightState, watch } from "../spotlight";
import { recordStep } from "../walkthrough";
import { expectedReceived } from "../diagnosis";
import { goto, dismissOverlays, readCart, settleAfter } from "../store";
import { project } from "../project";
import { resolve, pagePath } from "../elements";

const { Given, When, Then, BeforeStep, AfterStep } = createBdd(test);

let memoryBefore: Memory = {};

// diagnosis.json lists the failed requests and console errors of the failing step only; the walkthrough shows each step on its own.
BeforeStep(({ stepEvidence, memory }) => {
  stepEvidence.reset();
  Object.assign(spotlightState, { last: null, observed: null });
  memoryBefore = { ...memory };
});

/** What a failed assertion received, else the error's first line. */
function failedValue(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const { expected, received } = expectedReceived(message);
  if (received) return `received ${received}${expected ? ` (expected ${expected})` : ""}`;
  return (message.replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0] ?? "").slice(0, 200);
}

AfterStep(async ({ page, memory, $bddContext, $testInfo }) => {
  if (!watch.walkthrough || !spotlightState.active) return;
  const remembered = Object.entries(memory)
    .filter(([k, v]) => memoryBefore[k] !== v)
    .map(([k, v]) => `${k} = ${v}`)
    .join(", ");
  const error = $bddContext.step.error;
  const gherkin = $bddContext.bddTestData.steps.map((s) => s.textWithKeyword);
  await recordStep(page, project.outputDir, $testInfo, gherkin, $bddContext.step.title, error, [error === undefined ? (spotlightState.observed ?? "") : failedValue(error), remembered ? `remembered ${remembered}` : ""]);
});

Given("I open page {string}", async ({ page }, pageName: string) => {
  await goto(page, pagePath(pageName));
  await dismissOverlays(page);
});

When("I click {string}", async ({ page, memory }, element: string) => {
  await settleAfter(page, () => resolve(page, element, memory).click());
});

When("I type {string} into {string}", async ({ page, memory }, text: string, element: string) => {
  await resolve(page, element, memory).fill(text);
});

Then("I see {string}", async ({ page, memory }, element: string) => {
  await expect(resolve(page, element, memory)).toBeVisible({ timeout: project.visibleTimeoutMs });
});

Then("I see the text {string}", async ({ page }, text: string) => {
  await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: project.visibleTimeoutMs });
});

Then("{string} shows value {string}", async ({ page, memory }, element: string, value: string) => {
  await expect(resolve(page, element, memory)).toHaveValue(value);
});

Then("the bag holds at least {int} item(s)", async ({ page }, min: number) => {
  await expect(resolve(page, "cart link")).toHaveAccessibleName(/\d+/);
  // The bag updates asynchronously, so poll the cart rather than reading it once.
  await expect.poll(async () => (await readCart<{ item_count: number }>(page)).item_count, { timeout: 15_000 }).toBeGreaterThanOrEqual(min);
});

Then("the bag is empty", async ({ page }) => {
  await expect.poll(async () => (await readCart<{ item_count: number }>(page)).item_count, { timeout: 15_000, message: "cart.js still has items" }).toBe(0);
});
