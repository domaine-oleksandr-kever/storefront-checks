/**
 * The page-opening forms of `storefront-checks theme`: `--use-published` reads the published theme
 * from one unpinned page, `--name` reads `Shopify.theme.name` from one page per theme id. Both unlock
 * like a run (password, signature, pauses), log their opens to `page-loads.jsonl`, and stop at the
 * first refusal or challenge without retrying it.
 */
import { chromium, devices, type Page } from "@playwright/test";
import { project } from "./project";
import { installSignature, redact, resolveSignature, signatureBlocksRun, signatureSecrets, signatureStatus, signatureStopReason } from "./crawler";
import { openUnlocked, readTheme, type ThemeInfo } from "./store";
import { trackPageLoads } from "./session";
import { rememberThemeName } from "./theme";

type Opened<T> = { value: T | null; problem: string | null; pageLoads: number | null };

/** A fresh browser context (no saved session, whose cookies may hold a theme preview), signed as configured. */
async function withStore<T>(label: string, work: (page: Page) => Promise<T>): Promise<Opened<T>> {
  const secrets = [process.env[project.passwordEnv], ...signatureSecrets(project.crawlerSignature)].filter((s): s is string => !!s);
  const sig = signatureStatus(project.crawlerSignature, process.env, Date.now(), project.unsigned);
  let headers;
  try {
    if (signatureBlocksRun(sig)) throw new Error(signatureStopReason(sig));
    headers = project.crawlerSignature ? resolveSignature(project.crawlerSignature) : undefined;
  } catch (e) {
    return { value: null, problem: `${redact(e instanceof Error ? e.message : String(e), secrets)}; no page was opened`, pageLoads: 0 };
  }
  const browser = await chromium.launch();
  let logLoads: (() => number) | undefined;
  let value: T | null = null;
  let problem: string | null = null;
  let pageLoads: number | null = null;
  try {
    const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, ...(headers ? { serviceWorkers: "block" as const } : {}) });
    if (headers) await installSignature(context, project.origin, headers, project.crawlerSignature?.transport);
    logLoads = trackPageLoads(context, project.outputDir, label);
    value = await work(await context.newPage());
  } catch (e) {
    problem = redact(e instanceof Error ? e.message : String(e), secrets);
  } finally {
    pageLoads = logLoads?.() ?? null;
    await browser.close();
  }
  return { value, problem, pageLoads };
}

function remember(theme: NonNullable<ThemeInfo>): void {
  try {
    rememberThemeName(project.root, project.origin, String(theme.id), theme.name);
  } catch {
    // A name cache never fails the command.
  }
}

/** The published theme, read from `/` without a preview parameter; null with a problem when it could not be read. */
export async function readPublished(): Promise<{ theme: { id: string; name: string } | null; problem: string | null; pageLoads: number | null }> {
  const opened = await withStore("theme --use-published", async (page) => {
    await openUnlocked(page, "/", null);
    return readTheme(page);
  });
  const theme = opened.value;
  if (!theme) return { theme: null, problem: opened.problem ?? "the page did not expose Shopify.theme", pageLoads: opened.pageLoads };
  if (theme.role !== "main") return { theme: null, problem: `the unpinned page served theme ${theme.id} with role "${theme.role}", not the published ("main") theme`, pageLoads: opened.pageLoads };
  remember(theme);
  return { theme: { id: String(theme.id), name: theme.name }, problem: null, pageLoads: opened.pageLoads };
}

export type NameRead = { name: string | null; served: string | null };

/** One page per id, pinned to that id; a name counts only when the store served that very theme. Stops at a refusal. */
export async function readNames(ids: string[]): Promise<{ results: Map<string, NameRead>; problem: string | null; pageLoads: number | null }> {
  const results = new Map<string, NameRead>();
  const opened = await withStore(`theme --name ${ids.join(" ")}`, async (page) => {
    for (const id of ids) {
      await openUnlocked(page, "/", id);
      const theme = await readTheme(page);
      const served = theme ? String(theme.id) : null;
      if (theme && served === id && theme.name) {
        remember(theme);
        results.set(id, { name: theme.name, served });
      } else results.set(id, { name: null, served });
    }
    return true;
  });
  return { results, problem: opened.problem, pageLoads: opened.pageLoads };
}
