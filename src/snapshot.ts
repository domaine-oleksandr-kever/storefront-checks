/**
 * `storefront-checks snapshot`: unlocks the storefront the way a run does, opens one page on the
 * pinned theme, dismisses overlays from the element map, optionally clicks a few elements, and
 * prints what element discovery needs: Shopify facts (theme served, product forms and their variant
 * id fields, dialogs, live regions, cart lines and the elements that carry each line's variant id)
 * followed by an ARIA snapshot of the page. The facts are read from the DOM, open shadow roots
 * included; a role a component sets from script (ElementInternals) is only in the ARIA snapshot, so
 * that is the authority on roles and accessible names. Page opens go to `page-loads.jsonl`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { chromium, devices, type Locator, type Page } from "@playwright/test";
import { authFile, elementMap, project } from "./project";
import { pagePath, resolve } from "./elements";
import { installSignature, redact, resolveSignature, signatureBlocksRun, signatureSecrets, signatureStatus, signatureStopReason, withSignedHint } from "./crawler";
import { CouldNotCheck, dismissOverlays, readCart, readTheme, unlock } from "./store";
import { addSavedCookies, keepSession, reusableSession, saveSession, trackPageLoads } from "./session";

/** How long to let the page react after each `--click` (a drawer opening, a form re-rendering). */
export const CLICK_SETTLE_MS = 2500;

export type SnapshotOptions = { target: string; out?: string; within: string; clicks: string[]; headed: boolean };

type Facts = {
  forms: { form: string; visible: boolean; idFields: string[]; buttons: string[] }[];
  formCount: number;
  dialogs: string[];
  live: string[];
  product: string | null;
  carriers: Record<string, string[]>;
};

/** An element map name, or `role:name` (name is a case-insensitive regex) for an element not mapped yet. */
function locate(page: Page, target: string): Locator {
  if (elementMap.elements[target]) return resolve(page, target);
  const m = target.match(/^(\w+):(.+)$/);
  if (!m) throw new Error(`"${target}" is not in the element map and is not written as role:name`);
  return page
    .getByRole(m[1] as Parameters<Page["getByRole"]>[0], { name: new RegExp(m[2], "i") })
    .filter({ visible: true })
    .first();
}

function readFacts(page: Page, variantIds: string[]): Promise<Facts> {
  return page.evaluate((ids) => {
    const visible = (e: Element) => (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden" && !e.closest('[aria-hidden="true"], [inert]');
    const openTag = (e: Element) => e.outerHTML.slice(0, e.outerHTML.indexOf(">") + 1).replace(/\s+/g, " ").slice(0, 220);
    const text = (e: Element | null) => (e?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    // Text as rendered: a <slot> contributes the nodes assigned to it, which textContent leaves out.
    const flatText = (n: Node): string =>
      n instanceof HTMLSlotElement ? n.assignedNodes({ flatten: true }).map(flatText).join(" ") : n.nodeType === Node.TEXT_NODE ? (n.textContent ?? "") : [...n.childNodes].map(flatText).join(" ");
    const byId = (e: Element, id: string) => (e.getRootNode() as Document | ShadowRoot).getElementById(id) ?? document.getElementById(id) ?? all(`[id="${CSS.escape(id)}"]`)[0] ?? null;
    const label = (e: Element) => {
      const by = e.getAttribute("aria-labelledby");
      const named = by
        ? by
            .split(/\s+/)
            .map((id) => byId(e, id))
            .map((t) => (t ? flatText(t) : ""))
            .join(" ")
            .replace(/\s+/g, " ")
            .trim()
        : "";
      return e.getAttribute("aria-label") || named || text(e);
    };
    // Matches in the light DOM and in every open shadow root below it.
    const all = (selector: string, root: Document | Element | ShadowRoot = document): Element[] => [
      ...root.querySelectorAll(selector),
      ...[...root.querySelectorAll("*")].flatMap((e) => (e.shadowRoot ? all(selector, e.shadowRoot) : [])),
    ];

    const cartForms = all('form[action*="/cart/add"]');
    // A listing page has one form per product card; the first few show the pattern.
    const forms = cartForms.slice(0, 5).map((form) => {
      const linked = form.id ? `[form="${form.id}"]` : null;
      const idFields = [...all('[name="id"]', form), ...(linked ? all(`[name="id"]${linked}`) : [])];
      const buttons = [...all("button, input[type=submit]", form), ...(linked ? all(`button${linked}`) : [])];
      return {
        form: openTag(form),
        visible: visible(form),
        idFields: idFields.slice(0, 6).map((f) => `${openTag(f)} value=${(f as HTMLInputElement).value}${(f as HTMLInputElement).checked ? " (checked)" : ""}`),
        buttons: buttons
          .filter(visible)
          .slice(0, 6)
          .map((b) => `"${label(b)}"${(b as HTMLButtonElement).disabled ? " (disabled)" : ""} ${openTag(b)}`),
      };
    });
    const dialogs = all('[role=dialog], [role=alertdialog], dialog, [aria-modal="true"]').map((d) => `${visible(d) ? "visible" : "hidden "} name="${label(d).slice(0, 60)}" ${openTag(d)}`);
    // Empty regions (carousels, idle status lines) are noise for discovery.
    const live = all('[role=status], [aria-live]:not([aria-live="off"])')
      .filter((e) => text(e) !== "")
      .slice(0, 15)
      .map((e) => `${visible(e) ? "visible" : "hidden "} text="${text(e)}" ${openTag(e)}`);
    const meta = (window as unknown as { ShopifyAnalytics?: { meta?: { product?: { id?: number; variants?: unknown[] }; selectedVariantId?: string } } }).ShopifyAnalytics?.meta;
    const product = meta?.product ? `product ${meta.product.id}, ${meta.product.variants?.length ?? "?"} variant(s), analytics selectedVariantId=${meta.selectedVariantId ?? "none"}` : null;
    const carriers: Record<string, string[]> = {};
    for (const id of ids) {
      carriers[id] = all("*", document.body)
        .filter((e) => [...e.attributes].some((a) => a.value.includes(id)))
        .slice(0, 20)
        .map((e) => {
          const box = e.closest('[role=dialog], dialog, [aria-modal="true"]');
          return `${visible(e) ? "visible" : "hidden "} ${openTag(e)}${box ? ` in dialog "${label(box).slice(0, 40)}"` : ""}`;
        });
    }
    return { forms, formCount: cartForms.length, dialogs, live, product, carriers };
  }, variantIds);
}

async function describe(page: Page, opts: SnapshotOptions, clicked: string[]): Promise<string> {
  const theme = await readTheme(page);
  type Line = { variant_id: number; quantity: number; final_line_price: number };
  const cart = await readCart<{ item_count: number; items: Line[] }>(page).catch(() => null);
  const ids = (cart?.items ?? []).map((i) => String(i.variant_id));
  const facts = await readFacts(page, ids);
  const here = new URL(page.url());
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`) : ["- none"]);
  const snapshot = await page.locator(opts.within).first().ariaSnapshot({ timeout: 15_000 });
  return [
    `# Snapshot of ${opts.target}${clicked.length ? ` after clicking ${clicked.map((c) => `"${c}"`).join(", ")}` : ""}`,
    `theme served: ${theme?.id ?? "unknown"} (${theme?.role ?? "?"}), expected ${project.themeId}${String(theme?.id) === project.themeId ? "" : "  <-- MISMATCH"}`,
    `page: ${here.pathname}${here.searchParams.has("variant") ? `  url variant=${here.searchParams.get("variant")}` : "  (no ?variant= in the URL)"}`,
    `title: ${await page.title()}`,
    `analytics: ${facts.product ?? "no product on this page"}`,
    "",
    '## Product forms (form[action*="/cart/add"]) with their name="id" fields and visible buttons',
    ...(facts.forms.length
      ? facts.forms.flatMap((f) => [`- ${f.visible ? "visible" : "hidden "} ${f.form}`, ...f.idFields.map((i) => `    id field: ${i}`), ...f.buttons.map((b) => `    button: ${b}`)])
      : ["- none"]),
    ...(facts.formCount > facts.forms.length ? [`- and ${facts.formCount - facts.forms.length} more forms like these`] : []),
    "",
    "## Dialogs",
    ...list(facts.dialogs),
    "",
    "## Live regions with text (role=status, aria-live)",
    ...list(facts.live),
    "",
    "## Cart (/cart.js) and the elements whose attributes carry each line's variant id",
    cart ? `item_count: ${cart.item_count}` : "- could not read /cart.js",
    ...(cart?.items ?? []).flatMap((i) => [`- variant ${i.variant_id}, quantity ${i.quantity}${i.final_line_price === 0 ? ", free line" : ""}`, ...(facts.carriers[String(i.variant_id)] ?? []).map((c) => `    ${c}`)]),
    "",
    `## ARIA snapshot of ${opts.within}`,
    snapshot,
    "",
  ].join("\n");
}

export async function snapshot(opts: SnapshotOptions): Promise<number> {
  const path = opts.target.startsWith("/") ? opts.target : pagePath(opts.target);
  let headers;
  try {
    const sig = signatureStatus(project.crawlerSignature, process.env, Date.now(), project.unsigned);
    if (signatureBlocksRun(sig)) throw new Error(signatureStopReason(sig));
    headers = project.crawlerSignature ? resolveSignature(project.crawlerSignature) : undefined;
  } catch (e) {
    console.error(`storefront-checks snapshot: could not check: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const browser = await chromium.launch({ headless: !opts.headed });
  const secrets = [process.env[project.passwordEnv], ...signatureSecrets(project.crawlerSignature)].filter((s): s is string => !!s);
    try {
    const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, ...(headers ? { serviceWorkers: "block" as const } : {}) });
    if (headers) await installSignature(context, project.origin, headers, project.crawlerSignature?.transport);
    trackPageLoads(context, project.outputDir, `snapshot ${opts.target}${opts.clicks.length ? ` --click ${opts.clicks.join(", ")}` : ""}`);
    const saved = reusableSession(authFile);
    if (saved) await addSavedCookies(context, saved);
    const page = await context.newPage();
    const typedPassword = await unlock(page, path);
    await dismissOverlays(page);
    const clicked: string[] = [];
    for (const target of opts.clicks) {
      await locate(page, target).click({ timeout: 10_000 });
      clicked.push(target);
      await page.waitForTimeout(CLICK_SETTLE_MS);
    }
    let report = await describe(page, opts, clicked);
    if (keepSession()) await saveSession(context, authFile, saved !== undefined && !typedPassword);
    report = redact(report, secrets);
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, report);
      console.log(`storefront-checks: snapshot written to ${opts.out} (${report.split("\n").length} lines)`);
    } else console.log(report);
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`storefront-checks snapshot: ${withSignedHint(redact(message, secrets), !!headers)}`);
    return e instanceof CouldNotCheck ? 2 : 1;
  } finally {
    await browser.close();
  }
}
