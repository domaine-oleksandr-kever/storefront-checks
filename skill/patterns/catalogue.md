# Check patterns

A pattern says, for one kind of check: what must be proven from the shopper's point of view,
which Shopify invariants it relies on, how to discover the elements on an unknown theme, and how
to prove the check can fail. Read the matching pattern before writing a scenario.

| Pattern | Status |
| --- | --- |
| [Add to bag](add-to-bag.md) | written |
| Listing filters | stub |
| [Search](#search) | written |
| [Sort](#sort) | written |
| Product page | stub |

For a stub, steps may exist already (`npx storefront-checks steps` shows them), but the
discovery procedure and negative proof are not written down. You may still write the scenario:
tell the person the pattern is not written yet, use `reference/discovery.md`, and design a
negative proof yourself (one step that must fail for a reason you name).

## How the catalogue grows

Patterns come from the domain owner's statements of "what must be true" for a part of the store.
Each statement becomes a pattern file with the four parts above. When a pattern needs a verb the
package does not have, a developer adds the step to the package; patterns never work around a
missing step.

## Listing filters

**What must be proven:** applying a filter value narrows the product list to a non-zero count
that matches what the filter promised, and removing it brings the list back.

Not written yet. What the filter and count steps match is in the package README
(`node_modules/storefront-checks/README.md`, "What the matching steps match"). **Clearing filters:** there is no dedicated step, on purpose. Map the
theme's own clear control as an element named `clear filters` (usually a link or button such as
"Clear all" or "Remove all" in the filters panel) and use `When I click "clear filters"`, then
`Then the product count returns to the remembered value`.

## Search

**What must be proven:** a term the store sells returns a results page with at least one result.

**Discovery.** Snapshot the home page with `--within header` and find the search button. Snapshot
again with `--click "search button"` (once it is mapped) to find the search panel, its field
(often a `combobox` or `searchbox`) and its submit button. Run a throwaway scenario up to the
submit to see the results page, then map its heading (the results heading usually names the term)
and one result (a heading or link inside the results list, narrowed with `within`). Pick a term
from the store's own product names in the listing snapshot; never invent one.

**Scenario shape:**

```gherkin
  Scenario: Searching for a sold term returns products
    Given I open page "home"
    When I click "search button"
    And I type "<term the store sells>" into "search field"
    And I click "search submit"
    Then I see "search results heading"
    And I see "search result"
```

**Negative proof:** the same scenario with a term the store does not sell (a made-up word). It
must fail at `And I see "search result"`, which proves the result element is not something every
results page shows. If it fails earlier, at the heading, the heading entry only matches pages with
results; say so.

## Sort

**What must be proven:** choosing a price order re-orders the list so the first few prices follow
it.

**Discovery.** Snapshot the listing page with `--click "sort control"` (a collapsed dropdown does
not list its options otherwise) and copy the exact option labels into `options`, for example
`"price low to high": "<label as shown>"`. Map `product card price` to the element that holds one
card's price, narrowed to `main`; check in the snapshot that its text holds a currency amount.
What the sort and price steps match (placeholders, scrolling, sale prices) is in the package
README.

**Scenario shape:**

```gherkin
  Scenario: Sorting by price low to high puts the first prices in order
    Given I open page "all products"
    When I sort the list by "price low to high"
    Then the first 4 product prices are in ascending order
```

**Negative proof:** sort the opposite way (`"price high to low"`) and keep the ascending check. It
must fail at the price step with "out of order". A failure that says "found k priced cards,
needed n" is not a proof: the list did not render enough prices, so fix the price element first.

**Lists fed by a third-party app.** On some stores the product list comes from a third-party
search or filter app with its own index. If that index holds products the storefront cannot show
(unpublished, or not available in this market), sorting can bring placeholder cards with no price
to the top, and "found k priced cards" or an order check can fail on some collections and not
others. That is a fact about one store: diagnose it (`reference/diagnosis.md`, rungs d and e),
and record it in that store's profile, never here. Then either choose a list where it does not
happen, saying why in the profile, or keep the scenario with `@known-limitation:<id>`
(`reference/tags.md`).

## Product page

**What must be proven:** choosing a variant updates what the shopper sees (selected state, price,
availability) and what Add to bag will send.

Not written yet.

## Parts drawn by an outside service (search, filters, sort)

Search results, filters and sort are often drawn in the browser by a third-party service: the
server sends a shell, the service fills it. Before you write an assertion, decide whether the part
is server-rendered or client-rendered and which request must finish first, and assert on what the
visitor sees after it. A hidden fallback block that becomes visible is a ready sign the service
failed, not the theme. A search form's submit may also be handled by script (a service call, a
redirect for some terms): read the submit handler first, and pick a term that is not redirected.
In the verdict, say which side failed.
