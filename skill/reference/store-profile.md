# The store profile

Everything you learn about one store goes into that store's project, never into this skill or
the package. Element locators and page paths go in the element map; everything else you learn
(what the storefront is made of, what limits a check, what the person decided, what only a
developer can answer) goes in the **store profile**: a Markdown file in the project, by default
`checks/store-profile.md` (the config key `profile` moves it). It is committed with the feature
files, because the summary reads it: a `@known-limitation:<id>` scenario needs an entry `<id>`
there, in CI as much as locally.

Three kinds of reader use it: a QA engineer (what does this check not cover, and why), a developer
(what was seen, where, how to reproduce it, what would fix it) and you, at the start of the next
session (what not to rediscover).

## Rules

- **Read it first.** At the start of every session, before discovery, read the whole profile.
  Treat each entry as a lead to verify, not as a fact about today's storefront: themes and apps
  change. When a run contradicts an entry, correct the entry.
- **Create it on first use** from the template below, if the project has none.
- **Correct, never duplicate.** One entry per fact. When you learn more, edit the entry, raise or
  lower its certainty, and add to its `Updated` line what changed and when. When a limitation is
  lifted, say so in the entry and remove the tag from its scenarios; delete the entry only when
  nothing refers to it any more.
- **Date everything** (`YYYY-MM-DD`) and name the theme id a fact was seen on.
- **Say how sure you are**, with one of four words:
  - **observed**: seen on the storefront, cause not shown;
  - **confirmed in theme code**: you found the code that does it; give the file path (and commit);
  - **confirmed by a person**: name the role or person and the date;
  - **guess**: not checked; add what would confirm it.
  Never write a cause as fact when it is a guess. "Likely" plus what would confirm it is honest.
- **Evidence is something someone can repeat:** the command, the page name, counts ("6 of 24
  cards had no price, 3 runs of 3"), the date. No screenshots of the unlocked storefront, no
  traces, no session files.
- **Never a secret:** no password, token, cookie, session file, customer or order data, personal
  details. Ticket keys, file paths and commit hashes are fine.
- **Ids** of known limitations are short lowercase words joined by hyphens (`sorted-placeholders`)
  and never change once a scenario's tag uses them; rename the tag and the entry together.

## Template

Copy this into the project as the profile and fill it in as you learn. Leave a section's
placeholder line in place until there is something to say.

```markdown
# Store profile

What this storefront is made of, what limits its automated checks, and what people decided.
Kept up to date by the storefront-scenario skill and by people; read it before writing or
running a check. Facts here are about this store only. Never put a password, token, cookie or
customer data in this file.

Store: <store domain> · Theme under test: <theme id> · Last reviewed: <YYYY-MM-DD>

How sure a fact is: **observed** (seen, cause not shown) · **confirmed in theme code** (with the
path) · **confirmed by a person** (who, when) · **guess** (not checked; what would confirm it).

## What the storefront is made of

| Part | What was found | How sure | Source | Seen |
| --- | --- | --- | --- | --- |
| Theme | <theme name if shown, theme id served, whether the pin held> | observed | snapshot | <date> |
| Overlays | <dialogs that appear on load, how often, how the map handles them> | | | |
| Parts rendered by third-party apps | <which parts of which pages, and the signs: custom element, script origin, markup not in theme files> | | | |
| Variants | <how options are modelled, e.g. each colour is its own product joined in one picker> | | | |
| Listings and search | <how the product list, filters, sort and search behave> | | | |
| Bag | <drawer or cart page, free items added, how lines carry the variant id> | | | |
| Rate limiting and bot protection | <refusals seen (429, 403, challenge page), on which paths, after how many page opens in the session (from `budget`), local or CI, Retry-After if given; pacing set in the config; crawler signature: yes/no, domain, expiry date, who owns it (never the values)> | | | |

## Known limitations

None recorded yet.

<!-- One entry per limitation. The heading is "### <id>: <what happens, one line>"; the id is what
     a scenario's tag names (@known-limitation:<id>) and the summary shows the line after it.

### <id>: <what happens, one line>

- **What happens:** <what a shopper or a check sees>
- **Where:** <page names and element names from the element map; which kinds of page>
- **How it was observed:** <command, counts, theme id, date>
- **Likely cause:** <cause> (**how sure:** observed / confirmed in theme code / confirmed by a person / guess)
- **Source:** <file path, commit, ticket key, or "none found">
- **Effect on checks:** <which assertion is unreliable and how>
- **Scenarios affected:** <feature file > scenario name, each tagged @known-limitation:<id>>
- **What would lift it:** <the change, and how to tell it happened>
- **Recorded:** <date> · **Updated:** <date: what changed>
-->

## Decisions

None recorded yet.

<!-- ### <YYYY-MM-DD>: <what was decided, one line>
- **Decided by:** <role or name> · **Why:** <reason> · **Applies to:** <scenarios, pages> -->

## Open questions for a developer

None recorded yet.

<!-- A short question is one dated line. A full developer note (theme defect or needs a developer)
     takes this shape, the same content as the note offered for the Jira ticket:

### <YYYY-MM-DD>: <Theme defect | Needs a developer>: <one line>

- **Asked for:** <what the QA engineer wanted checked, in their words>
- **Tried, in order:** <each step of the diagnosis and what it showed>
- **Where it fails:** <scenario, step, runs, first line of the message, page names, theme id, local or CI>
- **Possible ways to solve it:** <package step / theme fix / store data fix, each with how sure>
- **Posted to Jira:** <yes, ticket key and date / no> · **Answered:** <date and answer, or "not yet">
-->
```

## What goes where

| You learned… | It goes in… |
| --- | --- |
| How to find an element, a page path, an option label, an overlay's close button | the element map |
| That a part of a page is rendered by a third-party app, how variants are modelled | profile, "What the storefront is made of" |
| That a check cannot be reliable on this store, and why | profile, "Known limitations", plus the tag on the scenario |
| What the person said a word or a pass means ("'in the bag' means visible in the drawer") | profile, "Decisions" |
| That the store refused or challenged the runner, and after how much traffic | profile, "What the storefront is made of", rate limiting and bot protection row |
| A fact from the store's admin data (published, in stock, variant count, apps) | the part's row or the limitation's evidence, with the source ("admin connector", "project MCP server" or "admin assistant, pasted by <role>") and the date; see `reference/store-data.md` |
| A question only a developer can answer | profile, "Open questions for a developer" |
| A defect in the theme, or something only a developer can fix | a normal red scenario (or none), the developer note from `reference/diagnosis.md` rung g, offered for the Jira ticket, and the same note under "Open questions for a developer" |
| Anything true on every Shopify theme | nowhere new: it is already in `reference/shopify-invariants.md`, or belongs in this skill through a developer |
