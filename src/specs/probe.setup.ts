// One plain, unauthenticated load of the storefront root: can the runner reach the store at all?
import { test } from "../fixtures";
import { authFile, project } from "../project";
import { CouldNotCheck, CHALLENGE_TEXT, pauseBeforeOpen } from "../store";
import { reusableSession } from "../session";

const BLOCKED_STATUSES = [403, 429, 503];

test("storefront is reachable", async ({ page }) => {
  // A reused session was reachable minutes ago, and the unlock's own page open still stops on a block.
  if (reusableSession(authFile)) return;
  await pauseBeforeOpen(page);
  const res = await page.goto(`${project.origin}/`);
  const status = res?.status() ?? null;
  const headers = res?.headers() ?? {};
  const body = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  const challenge = CHALLENGE_TEXT.test(await page.title()) || CHALLENGE_TEXT.test(body.slice(0, 2000));
  if ((status !== null && BLOCKED_STATUSES.includes(status)) || "cf-mitigated" in headers || challenge) {
    throw new CouldNotCheck(`storefront blocked the runner (${status ?? "no response"}${challenge ? ", challenge page" : ""})`);
  }
  if (status !== 200) throw new CouldNotCheck(`storefront gave an unexpected answer (${status ?? "no response"})`);
});
