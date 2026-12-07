# Steps and element map

`npx storefront-checks steps` prints the current step list from the step code.

## Project files

| File | Holds |
| --- | --- |
| `storefront-checks.config.json` | Store, theme, checks and paths. See [configuration.md](configuration.md). |
| `checks/features/*.feature` | Gherkin scenarios that use the steps below. |
| `checks/elements.json` | The element map. |
| `checks/store-profile.md` | The store profile: what the store is made of, known limitations, decisions. |
| `.github/workflows/storefront-checks.yml` | The CI workflow, in the repository root. See [ci.md](ci.md). |

## Steps

```gherkin
# bag
When I remember the selected variant
Then the selected variant is different from the remembered one
When I set the quantity to <qty>
When I add the product to the bag
Then the bag panel is open
When I close the bag panel
Then the bag shows the added product
Then the bag shows the added product with quantity <qty>
Then the bag shows variant "<id>"
Then the store's cart contains the added product

# basic
Given I open page "<pageName>"
When I click "<element>"
When I type "<text>" into "<element>"
Then I see "<element>"
Then I see the text "<text>"
Then "<element>" shows value "<value>"
Then the bag holds at least <min> item(s)
Then the bag is empty

# listing
When I remember the product count
When I apply the first available value of filter "<filter>"
Then the product count changes and is not zero
Then the product count returns to the remembered value
When I sort the list by "<choice>"
Then the first <n> product prices are in ascending order

# product
When I choose another value of option "<option>"
Then the chosen option value is shown as selected
```

Write `"<...>"` values in double quotes and `<...>` values as whole numbers.
`Given`, `When`, `Then` and `And` are interchangeable.

| Step group | Element names it reads |
| --- | --- |
| bag | `add to bag`, `product title`, `quantity field`, `increase quantity`, `bag panel`, `bag line remove button` |
| basic | `cart link` |
| listing | `filters panel`, `product count`, `sort control`, `product card price`, and `options` for sort labels |
| product | `add to bag` (the option step reads the variant id from its form) |

## Element map

```json
{
  "pages": { "home": "/", "a product": "/products/some-handle" },
  "elements": {
    "add to bag": { "role": "button", "name": "^Add to bag$", "within": "main" },
    "bag panel": { "role": "dialog", "name": "^Your cart" },
    "bag line remove button": { "css": "button[data-variant-id='{addedVariantId}']", "within": "#cart-drawer" },
    "popup close": { "role": "button", "name": "^Close$" }
  },
  "options": { "price low to high": "Price, low to high" },
  "overlays": { "dismiss": ["popup close"], "hide": [".chat-widget"] }
}
```

| Key | Meaning |
| --- | --- |
| `pages` | Page name to path. Read by `I open page` and `snapshot`. |
| `elements` | Element name to an entry. Steps use the first visible match. |
| `options` | A word in a scenario to the label the theme shows. Read only by `I sort the list by`. |
| `overlays.dismiss` | Element names to click when visible within 5 s of a page open. |
| `overlays.hide` | CSS selectors hidden on each opened page and left out of accessibility scans. |

The overlay keys apply to `I open page`, `snapshot` and accessibility scans, not to pages loaded by a click.
The Shopify preview bar is always hidden.

Keys of one element entry:

| Key | Meaning |
| --- | --- |
| `role` | ARIA role, as in Playwright `getByRole`. Required unless `css` is set. |
| `name` | Accessible name: a case-insensitive regular expression. Not anchored; write `^…$` yourself. |
| `level` | Heading level, with `"role": "heading"`. |
| `checked` | `true` or `false`: only checked or only unchecked controls. |
| `css` | A CSS selector. When set, `role`, `name`, `level` and `checked` are ignored. |
| `hasText` | Keeps matches whose text matches this case-insensitive regular expression. |
| `within` | A CSS selector that limits the search. Ignored when `inside` is set. |
| `inside` | Another element name. The search is limited to its first visible match. |
| `note` | Ignored by the runner. Say why the entry needs CSS. |

## Placeholders

`{placeholders}` work in `name`, `hasText` and `css`.
An earlier step in the same scenario fills them.
In `name` and `hasText` the value is regex-escaped. In `css`, quotes and backslashes are removed.
Only these lookups fill them: the element of `I click`, `I type … into`, `I see` and `… shows value`, and `bag line remove button`.
Any other lookup with a placeholder fails with "Element map needs {…} but no earlier step remembered it".

| Placeholder | Filled by |
| --- | --- |
| `{addedVariantId}`, `{addedQuantity}`, `{pageVariant}`, `{productTitle}` | `I add the product to the bag` (`{addedVariantId}` also by `the bag shows variant`) |
| `{rememberedVariant}` | `I remember the selected variant` |
| `{filterValue}`, `{filterCount}` | `I apply the first available value of filter` |
| `{optionValue}`, `{optionName}` | `I choose another value of option` |
| `{count}` | `I remember the product count` |

## What the matching steps match

- **`I choose another value of option "<option>"`** finds, in `main`, the first visible `group` whose name matches `^<option>\b` (any case).
  `"Color"` matches `Color` and `Color: "Red"`, not `Colour`. Leave out any colon.
  It ticks the first unchecked `radio` in the group, available or not. A hidden input falls back to its `<label for>`.
  It waits up to 5 s for the variant id in the "add to bag" form to change and hold for 0.5 s.
  It does not fail when the id stays the same. Prove the change with `I remember the selected variant` and `the selected variant is different from the remembered one`.
- **`the chosen option value is shown as selected`** needs a checked radio in the same group whose name contains the chosen value.
- **`I apply the first available value of filter "<filter>"`** takes the first visible "filters panel".
  Inside it, it takes the first `group` with an element whose whole text is exactly `<filter>` (case-sensitive).
  When groups are nested, the outer group wins.
  When no unchecked, enabled checkbox is visible, it clicks the title to expand the group.
  Then it ticks the first visible unchecked, enabled checkbox.
  When the checkbox label ends in a count, such as `Red (12)`, the count step later needs the product count to equal 12.
- **Product count** is the first run of digits in the first visible "product count" element, commas removed.
  `120 products` reads 120. `Showing 1-24 of 120` reads 1, so map an element whose first number is the total.
  The filter and sort steps wait up to 20 s for the count or the list to change.
- **`I sort the list by "<choice>"`** looks up `<choice>` in `options`, else uses it as is.
  A native `<select>` gets the option by label.
  Any other control is clicked open; then the first visible `option` whose whole name is the label is clicked.
  The step needs the control to show the label within 20 s. A list already in that order is not a failure.
- **`the first <n> product prices are in ascending order`** reads each visible "product card price" in page order.
  A price is the lowest amount after a currency symbol: `$24.00 $30.00` reads 24. Cards without an amount are skipped.
  While it finds fewer than `<n>` prices, it scrolls down. It waits until the first `<n>` prices hold still for 1 s, up to 20 s.
  It fails with "found k priced cards, needed n" or "out of order".
- **The bag line steps** need the "bag panel" visible and the line's "bag line remove button" visible inside it.
  Shadow DOM and slots count. A line in a closed drawer does not count.
- No step clears filters. Map the theme's clear link as an element, for example `clear filters`, and use `I click`.

## Tags

### Expected to fail: `@pending`

Use `@pending` for a check that stays red until a developer's change lands.
The scenario still runs.

- It fails: the state is **expected to fail**. The run stays green.
- It passes: the state is **pending now passes**. The run exits 1. Remove the tag.

A failed `@pending` scenario does not count toward `--max-failures`.

### Known limitation

Use `@known-limitation:<id>` for a check that cannot be reliable on this store for a reason outside the theme.
The id must name an entry in the store profile:

```markdown
## Known limitations

### sorted-placeholders: After sorting, some product cards stay empty placeholders
```

The scenario runs. Its state is **known limitation: failed** or **known limitation: passed**, with the entry's line.
Neither state makes the run red or counts toward `--max-failures`.
These are a normal **fail**: a tag without an id, an id the profile does not have, and both tags on one scenario.

Neither tag is for a real defect. "could not check" and a failed setup win over both tags.
