# Discovery procedure

How to find the elements a scenario needs on a store and theme you have never seen. You need no
browser tool: the package's `snapshot` command opens the page the same way a run does.

Read the store profile first (`reference/store-profile.md`): it says which parts of this store
are rendered by apps, which overlays appear and which limitations are already known. Verify its
entries like any other claim, and correct them when the page says otherwise.

## Verify, do not trust

Anything you are told about the markup ("the variant id is on the button", "the drawer is called
Cart") is a hypothesis. Check it in a snapshot. If it is wrong, use what you found and tell the
person kindly: "I looked, and on this theme it is actually …". The same goes for element map
entries already in the project: if a run fails on one, re-check it before blaming the store.

## The snapshot command

```sh
npx storefront-checks snapshot "<page name or /path>" --keep-session --out .storefront-checks/discovery/<name>.txt
npx storefront-checks snapshot "<page>" --keep-session --within main --out …          # only the main content
npx storefront-checks snapshot "<page>" --keep-session --click "add to bag" --out …   # state after a click
```

It opens the page on the pinned theme (unlocking first if the storefront asks for the password,
or reusing the saved session with `--keep-session`), closes the overlays listed in the element
map and writes:

1. the theme served versus the expected one (stop on `MISMATCH`);
2. the page path and whether the URL carries `?variant=`;
3. the product forms (`form[action*="/cart/add"]`), their `name="id"` fields with values, and
   their visible buttons;
4. dialogs and live regions with text, read from the DOM;
5. the cart lines from `/cart.js` and, for each line's variant id, the elements whose attributes
   carry that id, with whether each is visible;
6. the ARIA snapshot: the accessibility tree, with roles, accessible names and link URLs.

Always use `--out`: a listing page's snapshot runs to well over a thousand lines. Then search the
file for what you need (`dialog`, `button "Add`, `spinbutton`, `group "`) instead of reading it
whole. Sections 3 to 5 are read from the DOM, including open shadow roots, but a component can
give itself a role from script (a drawer that is a dialog only to assistive technology), and that
shows only in the ARIA snapshot. So a section that says "none" is not proof something is absent:
when they disagree on a role, a name or whether a dialog is open, the ARIA snapshot is right.

The project needs a config and an element map before `snapshot` works. Measured: a snapshot
without a saved session costs 7 page opens, with `--keep-session` and a saved session 2. Every snapshot's opens count toward `npx storefront-checks budget`. Plan what you
need from one snapshot before taking the next. A snapshot is one page load: a dialog that shows
only on some loads (a region popup) may be missing from it and still block a run later (SKILL.md
step 5).

## Steps

1. **Pages.** Turn the person's words into paths. Snapshot the home page with `--within header`
   (or `nav`) to read real collection and product links from the ARIA snapshot's `/url` lines.
   For a product, prefer one that is available. When the check involves options, the product
   must have an option where choosing another value changes the variant id Add to bag will send.
   The `analytics:` line's variant count does not decide this: on stores that join separate
   products in one picker (each shade its own product), it says 1 variant although the option
   still changes the id. Check it with a throwaway scenario (step 4): `I remember the selected
   variant`, `I choose another value of option "<name>"`, `Then the selected variant is different
   from the remembered one`. Save each path under a descriptive page name. If the product goes out
   of stock later, only that path changes.
2. **Elements on the loaded page.** For each element name the steps need (printed under each
   group by `npx storefront-checks steps`), find it in the ARIA snapshot and write an entry:
   `- button "Add to Bag"` becomes `{ "role": "button", "name": "^Add to Bag$", "within": "main" }`.
   Count lookalikes: recommendation cards on a product page often have their own "Add to Bag".
   The steps use the first visible match, so narrow with `within` or `inside` when the first is
   not the one you mean.
3. **Facts behind the elements.** Check the Shopify facts the steps rely on. For the bag: is the
   "add to bag" button inside, or tied to, a product form whose `name="id"` field holds a variant
   id? See the pattern file for each check's facts.
4. **States after a click.** For the open bag panel and its lines, run `snapshot` with
   `--click "<element name>"` (a name from the element map) or `--click "<role>:<name regex>"`
   for something not mapped yet, for example `--click "button:^Add to bag$"`. `--click` can be
   repeated; each click waits a fixed 2.5 seconds, which is enough for a drawer to open but does
   not wait for a form to re-render. When a state needs a variant choice first, or needs the
   package's waits, write a **throwaway scenario** instead: the steps up to that state in
   `<features folder>/zz-discovery.feature`, run once with `--grep` (add `--show` to watch it in a browser);
   the failing step's message names the element that is missing. Delete the file afterwards.
   A collapsed control does not list its choices: a sort dropdown shows only its current value
   until it is opened. Snapshot with `--click "sort control"` to see its `option` names, and copy
   the exact label into the element map's `options`.
5. **Overlays.** If a dialog covers the page on load (region, newsletter, cookie consent), map
   its close button and list that name in `overlays.dismiss`. Third-party widgets that only sit
   in the way (chat bubbles) go in `overlays.hide` as CSS, with a `note`.
6. **Out of scope.** If a needed element lives inside an iframe or a third-party widget, or needs
   a login, stop and tell the person this check cannot be automated in this draft.
7. **Save and verify.** Write the entries, then run the scenario (SKILL.md step 5). A run is the
   real test of an entry; a snapshot only suggests it.

## Choosing a locator

- Role and accessible name first. Anchor names with `^…$` unless the name carries changing text
  (a count, a product name): then anchor the fixed part only, `"^Your bag"`.
- `within` takes a CSS selector (`"main"`); `inside` takes another element name.
- `css` only when there is no accessible handle, for example when two bag lines can only be told
  apart by a variant id in a data attribute. Write it from the attributes `snapshot` printed,
  with `{addedVariantId}` where the id goes, and add a `"note"` saying why it is CSS.
- `hasText` filters by visible text when the role and name are not enough.
- Never copy a class name that looks generated (long hashes, utility-class soup); it changes with
  the next build.
