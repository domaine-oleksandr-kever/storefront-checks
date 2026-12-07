# Tags that change how a result counts

A normal scenario passes or fails, and a failure makes the run red. Two tags change that. Both go
on the line above `Scenario:`, both still run the scenario every time, and the summary reports
them as their own outcomes.

| Tag | Use it when | Summary while it fails | Summary when it passes | Run red? |
| --- | --- | --- | --- | --- |
| `@pending` | The behaviour is **missing on purpose for now**: a developer's change will add it, and the check should go green when it lands. | expected to fail | **pending now passes** | only when it passes, so the change also removes the tag |
| `@known-limitation:<id>` | The check is **unreliable on this store** for a reason outside the theme change being tested, recorded as entry `<id>` in the store profile (for example, a list fed by a third-party app shows placeholder cards). | known limitation: failed | known limitation: passed | never |

Use neither when a scenario simply fails: that is a defect or a wrong element map entry until
the diagnosis (`reference/diagnosis.md`) says otherwise.

## Never use a tag to silence a real defect

If the evidence says the theme is broken (the same step fails on every product and every
collection you tried, and the theme renders the broken part), the scenario stays a normal red
check and you report a defect. A tag is for a cause outside what the check is about, written down
with evidence. When you are not sure which it is, leave the scenario red, say what you saw, and
add an open question to the profile.

Do not loosen an assertion to get green either (fewer prices, a weaker element, a different
page chosen only because it passes). Changing the page is fine when the page was the problem and
the profile says why.

## `@pending`

```gherkin
  @pending
  Scenario: Free shipping message shows on the product page
    Given I open page "a product"
    Then I see "free shipping message"
```

Trust a pending scenario only when:

- it fails at **its own assertion step**, the one that describes the missing behaviour, in all
  three runs, never at an earlier step such as opening the page or finding an element; and
- a **positive control** passes: a normal scenario on the same page that uses the same elements up
  to that step, so you know the page and the element map work and only the missing behaviour is
  red.

## `@known-limitation:<id>`

```gherkin
  @known-limitation:sorted-placeholders
  Scenario: Sorting by price low to high puts the first prices in order
    Given I open page "all products"
    When I sort the list by "price low to high"
    Then the first 4 product prices are in ascending order
```

The id names an entry under "Known limitations" in the store profile, whose heading is
`### sorted-placeholders: <what happens, one line>`. The summary shows that line next to the
result, so a reader sees why the check does not count. The package enforces the link:

- a tag without an id, an id the profile does not have, or a scenario tagged both `@pending` and
  `@known-limitation` is reported as a normal **fail** that says what is wrong;
- "could not check" (a block, a challenge, a setup failure) still wins over both outcomes.

Before you tag a scenario:

1. The diagnosis reached rung g with a cause outside the theme change under test, and the profile
   entry is written with its evidence, how sure you are, and what would lift it.
2. The scenario still checks what it should whenever the limitation does not strike: the steps
   are the same as a normal scenario's. Keep the assertion strict.
3. A failure still reaches a person: "known limitation: failed" rows show the failing step and
   message. Look at them; a new kind of failure there is a new diagnosis, not more of the old one.

When it keeps passing (several runs and CI over some days), check whether the limitation was
lifted: if so, update the entry and remove the tag.
