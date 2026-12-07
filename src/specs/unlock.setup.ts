// Unlocks the storefront (or reuses a saved session), confirms the theme pin, and saves a session with an empty cart for every check.
import { test } from "../fixtures";
import { authFile } from "../project";
import { unlock } from "../store";
import { addSavedCookies, reusableSession, saveSession } from "../session";

test("unlock storefront and pin the theme", async ({ page }) => {
  // Two bounded page opens around the password form, each with one retry, can outlast the default 90 s.
  test.setTimeout(test.info().timeout + 60_000);
  const saved = reusableSession(authFile);
  if (saved) await addSavedCookies(page.context(), saved);
  const typedPassword = await unlock(page);
  await saveSession(page.context(), authFile, saved !== undefined && !typedPassword);
});
