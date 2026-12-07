# Pattern: add to bag

## What must be proven

From the shopper's point of view: the product and variant they chose is the one that lands in
the bag, they can see it there, and with the quantity they chose. Proof comes from what the
shopper sees; the store's cart data is a second check, never the only one.

## Invariants it relies on

- Adding posts to `/cart/add` with the variant `id` and `quantity` (any theme).
- `/cart.js` lists the cart's lines by `variant_id` (any theme).
- The selected variant id is kept in the product form's `name="id"` field (common, verify).
- The bag shows a line that carries the variant id somewhere in its markup (common, verify).

## The proof, in order

1. **Find where the page keeps the selected variant.** The steps read it from the `name="id"`
   field of the form that owns the visible "add to bag" button.
2. **Wait for the re-render to settle** after any option choice. `I choose another value of
   option` does this: the id must change and then hold still while Add to bag is enabled.
3. **Remember what was really sent.** `I add the product to the bag` watches the `/cart/add`
   request, remembers its variant id and quantity, and fails if the request's id differs from the
   id the page showed, or if the store refused the add.
4. **The bag panel is open.** `Then the bag panel is open`.
5. **The line is visible, found by variant id.** `the bag shows the added product` requires the
   "bag panel" to be visible and the "bag line remove button" for the remembered id to be visible
   inside it, then a visible link with the product title in the same line.
6. **The quantity in that line.** `the bag shows the added product with quantity <qty>` reads the
   first quantity field (spinbutton) in that line.
7. **Store data agrees, as a second check.** `the store's cart contains the added product` finds
   the line in `/cart.js` by variant id and compares the quantity.
8. **Prove the check can fail** (below).

## Element names it needs

Use the exact names `npx storefront-checks steps` prints for the **bag** group, plus the
**product** group when the scenario changes an option (the option step lives there). At the time
of writing: `add to bag`, `product title`, `quantity field`, `increase quantity` (used when the
quantity field cannot be typed into), `bag panel`, `bag line remove button`.

## Discovery on an unknown theme

1. Pick a product page (SKILL.md, discovery step 1). For an option check, pick a product where
   choosing another option value changes the variant id that Add to bag will send. That is the
   test, not "the product has several variants": where each shade or colour is a separate product
   joined in one picker, the product reports 1 variant and the option still changes the id. Find
   the option group in the ARIA snapshot: a `group` holding `radio` entries. The step matches a
   group in `main` whose accessible name **starts with** what you pass, case-insensitively,
   followed by a word boundary. When the ARIA name includes the selected value, for example
   `group "Color: \"Ruby\""`, pass only the fixed words before the colon, without the colon:
   `I choose another value of option "Color"`. If options are a dropdown or are not radios in a
   named group, the option step cannot be used: leave it out, or report "needs a new step" if the
   variant choice is the point of the check. Prove the id changes with a throwaway scenario:
   `I remember the selected variant`, the option step, `Then the selected variant is different
   from the remembered one`. The option step alone does not fail when the id stays the same.
2. Snapshot the product page with `--within main`. Map `add to bag` (a button), `product title`
   (usually the level 1 heading: `{ "role": "heading", "level": 1, "name": ".+", "within": "main" }`)
   and `quantity field` (a `spinbutton`), plus `increase quantity` if there is a plus button.
3. In the snapshot's product forms section, confirm that the form holding the "add to bag"
   button has a `name="id"` field with a variant id. If the button has no form, or the form has
   no such field, stop: the bag steps cannot read the variant on this theme. If someone told you
   the id lives elsewhere (on the button, in the URL), this is where you check it.
4. Snapshot again with `--click "add to bag"`. In the ARIA snapshot, find the dialog that holds
   the new line and map `bag panel` by role and the fixed part of its name. The open drawer may
   appear **only in the ARIA snapshot** and not in the snapshot's "Dialogs" section (a component
   that sets its dialog role from script); trust the ARIA snapshot. If no dialog appears
   and the page moved to `/cart`, the theme has no bag panel: tell the person the panel steps do
   not apply.
5. In the cart section of that snapshot, look at the elements that carry the line's variant id
   and pick one that is visible, inside the bag line, and unique to it (a remove button or a
   quantity control usually is). Write `bag line remove button` as CSS from its attributes with
   `{addedVariantId}` in place of the id, and a `note` saying why it is CSS. If the attribute
   holds more than the id (for example `<id>:<key>`), use a prefix match: `[data-line^='{addedVariantId}:']`.
   Add `within` only when the bag's container has a stable selector. The selector must not also
   match the product page's own hidden id field or option inputs, which carry the same id: check
   in the cart section that exactly one visible carrier fits it. The line must also contain a link to the product
   (`/products/…`) whose name holds the product title; check that in the ARIA snapshot under the
   dialog.
6. Write the scenario and run it three times.

## Scenario shape

```gherkin
Feature: Bag

  Scenario: Chosen variant lands in the bag with its quantity
    Given I open page "a product whose option changes the variant"
    When I remember the selected variant
    And I choose another value of option "<option group name>"
    Then the selected variant is different from the remembered one
    And I set the quantity to 2
    And I add the product to the bag
    Then the bag panel is open
    And the bag shows the added product
    And the bag shows the added product with quantity 2
    And the store's cart contains the added product
```

Leave out the three option lines when the check is not about a choice, and the quantity lines
when quantity is not part of the check.

## Negative proof

Write these into the throwaway negative-proof file (SKILL.md step 7), each starting with the same
steps as the real scenario up to the add:

- **A wrong variant is not found.** After `Then the bag panel is open`, add
  `Then the bag shows variant "1"`. It must fail at that step. This proves the line lookup really
  depends on the id.
- **A closed panel does not count.** After the add, `When I close the bag panel`, then
  `Then the bag shows the added product`. It must fail at that last step, `the bag shows the added
  product`, with "the bag panel is not open". This proves the line is checked on what the shopper
  sees, not just present in the page. If the panel does not close
  with Escape, the close step fails first: report that this proof could not be made.

## Known limits

A promotion service may add a free line to the bag after an add. Count paid lines, or set
`cart.ignoreZeroPriceLines`, rather than expecting exactly one line.

Not covered by this pattern yet: several lines in the bag, a sold-out variant (the option step
picks the first unchecked value, available or not), free items that arrive late, mobile layout,
and a theme without a bag panel.
