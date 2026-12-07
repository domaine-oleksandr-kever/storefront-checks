# Diagnosing a failing or flaky check

## Signs that separate the causes

Look up what you saw before you guess. The ladder below confirms it.

| Sign seen | Points to | How to confirm |
| --- | --- | --- |
| HTTP 429 or 403 on the page's own requests, a "verify your connection" page | the store blocks the runner | the refusal lines in the summary; passes later or from another address |
| Passes locally, refused from CI | the store blocks the runner (address) | compare the two runs' refusal counts |
| HTTP 500 and the platform's generic error page on one path only | store or platform, not the scenario | `status` on that path; the same path in a normal browser |
| Element not found, page otherwise normal, HTTP 200 | the test (element map) or a theme change | `snapshot` of the page; was the label or structure changed recently |
| Element appears, but later than the wait | the test (timing), only after every row above is ruled out | timestamps or trace; never assume timing first |
| Value wrong but the same on every run (count, price, variant) | theme code or store data | admin data: published, in stock, in the collection |
| Value differs between runs | store data or a third-party service | repeat once and compare; find which service feeds the block |
| Placeholder cards, "unknown product", empty listing | store data: the listing returns items the store does not publish | admin data: unpublished products inside the collection |
| Passes on one product or collection, fails on another | store data | try a second page before blaming the theme |
| Works for a visitor, fails only for the automated browser | the test's transport or bot protection | the one scenario in a headed browser |

Every diagnosis ends with the verdict block (rung g). "Unknown" is an honest verdict.

A check that fails or flakes is yours to explain before you hand anything back. Work down this
ladder. Each rung says what to do, what the result means and where to write it down. Skip a rung
only when an earlier one already answered its question, and say which rung settled it.

**Budget.** Per failing scenario: at most **8 commands that open pages** (runs and snapshots
together) and about **40 page opens** (the difference in `npx storefront-checks budget` this session), whichever
comes first. For the **whole session**, all scenarios together: at most **20 such commands** and
about **150 page opens** (`budget`, "this session"). One page open can mean hundreds of requests to the store
(scripts, images, section and app fetches), so the open count understates the load. Re-reading
files you already have costs nothing; prefer it. When either budget is spent, go straight to
rung g with what you have, and say that you stopped at the budget.

**Run little while you diagnose.** Prefer `snapshot` and one run of the one scenario
(`--grep "<name>"`). Do not use `--repeat-each` until the scenario has passed once. Pacing values
for one store (`timing.*`) belong in the project config, and limits you observed (a refusal after
so many opens) in the store profile.

**Copy before you re-run.** Each run overwrites `summary.md`, `results.json` and `report.json`,
and empties `test-results/`. Before any re-run, copy what you still need (the message, the
failing step, the relevant lines of `error-context.md`) into your own notes. Never copy a trace or
`auth.json`.

## First: read the signature status line

Read the line under the summary's title: `Store: … · Theme: … · Run: … · Crawler signature: …`.

- `expired on <date>` or `configured but the secret is missing`: no page was opened. This is not a
  scenario problem: **do not edit, re-run or diagnose the scenarios.** Tell the person in plain
  words what the callout says (a store admin creates a new signature and both secrets are
  replaced, or which variable to set and where), and write the developer note from rung g with
  that cause. Then stop.
- `configured, but the two secrets look swapped` or `… holds more than one line`: no page was
  opened. Tell the person which secret to fix; the run log's "signature shape" lines and
  `signature.shape` in `results.json` show the facts (length bucket, line count, which parameters
  are present, whether it looks like a Signature-Input or a Signature, what was tidied). Never ask
  for or print the value itself. Then stop.
- `configured, expiry unknown (<hint>)`: pass the hint on. "No expires parameter" usually means the
  value was cut short when it was pasted; "shaped like a Signature" means it went into the wrong
  secret. Checks still ran signed.
- `in use, expires in N days`: say so in your retelling, so the person can ask for a new one in
  time.
- `configured, switched off in the workflow`: a CI run with `STOREFRONT_SIGNATURE=off`, so no page
  was opened. Not a scenario problem: tell the person the workflow must not switch the signature
  off, and stop.
- `unsigned control run`: a deliberate unsigned CI run. It is never green and must not be used to
  approve the pull request; compare it with a signed run rather than reading it alone.
- `local run, unsigned`: normal on the person's machine. If the store refused requests, the
  signed CI run may still pass; say so rather than changing the scenario.
- `… signed by the browser, experimental` or `configured, switched off for this run`: a diagnostic
  run (README, "Signed transport"); compare it with the other variants rather than reading it alone.
- Anything else: go on.

## Then: is this path served to the runner at all?

When a scenario fails on a page the store answered with an error (a row such as "The store
answered the page `/search` with a server error (HTTP 500)."), separate a store or platform answer
from a scenario or element-map problem before you touch the scenario. Run the `status` command on
the path and a few neighbours, for example `/search`, `/search?q=zzzz-no-such-term`,
`/search?q=shoe` and `/collections/all` (at most 12 paths; every path is one page open). If a
signed request fails where an unsigned one works, run the same paths three ways, signed with each
transport and unsigned, each with its own `--out` (README, "Run it in CI"), and compare the rows:

- every variant gets the error: the store or platform answers that path this way; not a scenario
  problem;
- only signed variants get it: the signature on that path; the developer note says so. Shopify's
  robots rules disallow some paths for crawlers (search among them); whether signed automation is
  served on such paths is an open question, so write it as one;
- only the `refetch` variant gets it: the runner's signed transport (HTTP/1.1, no zstd, rebuilt
  Sec-Fetch headers); a package problem, not a store one;
- no variant gets it: the path is served; go on with the rungs below.

The `status` command stops at a 429, 403 or challenge page; treat that as a refusal (next section).

## Then: is the store refusing the runner?

Check this before you blame data, timing or the theme. The callout above the table, when there
is one, names the most likely cause. Look in the run's output
(`.storefront-checks/run.log`, `summary.md`, `results.json`) for "COULD NOT CHECK", `HTTP 429`,
`HTTP 403`, "challenge page", a line saying the store refused requests or that the run backed
off, and a refusal named in a step's message (for example "cart add was refused (HTTP 429)").
If the output is not clear, the failed test's trace lists the responses (unzip it as in rung e
and look for 429 or 403 answers from the store's host).

If you find a refusal:

- the outcome is **could not check**, not a failure; say so plainly;
- **stop opening pages** for the rest of the session: no re-runs, no snapshots;
- record it in the store profile ("What the storefront is made of", the rate limiting and bot
  protection row): the date, the status, the paths, how many page opens the session had made
  (from `budget`);
- for the hand-over, follow the store-blocking branch in `reference/handover.md`;
- if the status line says `Crawler signature: not configured`, the developer note recommends one:
  a store admin creates it (README, "Crawler access signature") and the store owner agrees to it.
  If it says `in use` or `expiry unknown`, the note says to check the signature's domain and, if
  it is right, that the store's limit was reached.
- a row whose message starts "The store answered the page" is a `fail`, not a
  refusal; its `error` and `documents` in `results.json` show which page opens got which status and whether
  they were signed. Put that list in the developer note rather than editing the scenario.

**Two rules for every rung:**

- Never loosen an assertion, swap to a weaker element or pick a page only because it passes.
- Never claim a cause you did not verify. Write "likely", how sure you are (the four words in
  `reference/store-profile.md`), and what would confirm it.

## a. Read the real error

Read the row in `.storefront-checks/summary.md`, then the same test in `results.json` (failing
step and first lines of the message), then, if that is not enough, the full error in
`report.json` and the page's state in `test-results/<test>/error-context.md`. Classify it:

| Kind | Signs |
| --- | --- |
| Element not found | "element(s) not found", a timeout waiting for a locator, "Element map needs …" |
| Click blocked by an overlay | message starts `Click blocked: <…> intercepts pointer events` |
| Nothing happened after an action | the action passed, the next step timed out waiting for a change (count, prices, bag panel) |
| Wrong value | the step ran and compared: "out of order", a count that differs, a different variant id |
| Setup failed | the summary starts "Setup failed"; no scenario ran |
| Could not check | 403, 429, challenge page (also inside a step's message), wrong theme served: stop here and report "could not check" (see "First" above) |
| Differs between runs | the same scenario passed in one run and failed in another |

**Record:** nothing yet; keep the kind and the failing step for the rungs below.

## b. Run the same check again

One run of that scenario alone (`--grep "<name>"`). Only if it passed once and you need to know
whether it flakes, and the store has shown no refusals this session, three runs
(`--grep "<name>" --repeat-each 3`, without `--max-failures` so all three report).

- Fails 3 of 3 at the same step: a **stable failure**. Go on to c.
- Fails some runs: **flaky**. Compare the failing runs' messages: a click blocked in one run only
  is an overlay (rung c); a count or price that differs is data or timing (rungs d and f).
- Passes 3 of 3: it was a one-off. Run the full features folder once more before believing it.

**Record:** counts ("failed 2 of 3 at `<step>`") in your notes for rung g.

## c. Re-discover the element

Snapshot the page again (`reference/discovery.md`), with `--click` for states after a click, and
compare the element map entry with what the page shows now: role, accessible name, lookalikes
earlier in the page, a dialog over it.

- The entry no longer matches: the **map is out of date**. Fix the entry, re-run three times.
- A dialog covers the target on some loads: map its close button and add it to
  `overlays.dismiss` (clicked if it shows within 5 seconds of opening a page); if it can appear
  later, hide its container with a CSS selector in `overlays.hide`, with a `note`. Both apply only
  to pages opened with `I open page`, not to a page loaded by a click.
- The entry matches and the element is there: the element map is not the problem. Go on to d.

**Record:** the fixed entry in the element map; a recurring overlay in the profile ("What the
storefront is made of", Overlays row).

## d. Vary the data, one thing at a time

Separate "this product, collection or term" from "the theme". Change exactly one variable per
try, keep the steps the same, and use a throwaway file
`<features folder>/zz-diagnosis.feature` with temporary page names in the element map:

- another product of the same kind (pick one from a collection's links in a snapshot);
- another collection or the full product list (`/collections/all`);
- another filter value, another sort order, another search term the store sells.

| Result | Meaning |
| --- | --- |
| Fails everywhere at the same step | the theme or the element map, not the data. Go on to e. |
| Fails only on one product or collection | that page's data: out of stock, a missing option, an unpublished item, odd content. Note what differs. |
| Fails on pages from one source only (for example every list served by a search or filter app) | that source. Go on to e to find who renders it. |

With store data access (`reference/store-data.md`), compare what the storefront shows with what
the admin says before opening more pages: an unpublished or out-of-stock product behind a broken
card is a store limitation, not a theme bug.

Delete the throwaway file and the temporary page names afterwards, unless you keep a page
because the scenario should move to it.

**Record:** what you tried and the counts ("3 collections tried; 2 failed with 5 to 7 empty cards
of 24, 1 passed"), for rung g and the profile entry's "How it was observed".

## e. Find who renders the broken part

Is the broken part rendered by the theme or by a third-party app (a search or filter app, a
reviews widget, a loyalty block)? The page itself shows signs on any store:

- **Script and request origins.** The failed test's trace (`test-results/<test>/trace.zip`, kept
  for failed tests) holds the page's network requests and DOM snapshots. Unzip it inside that
  same test folder (`test-results/<test>/trace/`), where `clean` deletes it, and list the hosts
  requested; requests to hosts other than the store
  and `cdn.shopify.com`, scripts under `cdn.shopify.com/extensions/` (an app's theme extension) and
  paths under `/apps/` (an app proxy) point to an app. The trace holds the session cookie: keep
  it there, never copy it out, and let `clean` delete it.
- **Custom elements.** Tag names with a hyphen in the DOM snapshot, especially ones the theme
  does not define.
- **App blocks.** Elements inside a container whose id starts `shopify-block-`, or markup that
  no theme file produces.

**Theme code and history, when the project sits inside the theme's repository** (the git root
above the project folder has `sections/`, `snippets/` and `layout/`). You may now read it to
**explain** a behaviour:

- search the theme for the custom element, the section or snippet, or a visible string near the
  broken part (`git grep -n "<name>"`);
- find when and why it changed: `git log -S "<name>" --oneline`, `git log -p -- <file>`, and
  ticket keys in those commit messages; read a ticket or pull request with the Jira or GitHub
  tools this session has, if any.

Keep the line clear: **selectors and names still come from what the storefront shows**, never
from source. Source is for explaining. A cause found in source is written "confirmed in theme
code" with the file path (and commit); "the element is not in any theme file" is evidence that an
app renders it, not proof: say "likely rendered by a third-party app" unless a request or a
script origin confirms it.

**Record:** the profile's "What the storefront is made of" (the row for that part, with signs and
how sure), and the cause in your notes for rung g.

## f. Local versus CI

When a check passes locally and fails on the pull request (or the other way round), the
environment differs, but **do not assume it is timing**. A CI runner's address is usually
treated worse than a laptop's: stores refuse unsigned CI traffic after far fewer page loads, so
"it works locally" never shows it works in CI. A longer wait for page scripts is the
usual first guess and is often wrong: a CI-only failure on a part fed by a third-party app, or on
a variant change, can stay exactly the same with a wait four times longer. Look at the page state
before you name a cause:

1. **Get the page state at the moment of failure from CI.** `npx storefront-checks ci --pr <n>`
   writes each failed scenario's page tree to `.storefront-checks/ci/<run id>/snapshots/` and
   prints the path. For an artifact from a package older than 0.0.13, list the run's artifacts
   (`gh api repos/{owner}/{repo}/actions/runs/<run id>/artifacts --jq '.artifacts[].name'`) and
   download the one holding `error-context.md` (`gh run download <run id> -n <name> -D
   .storefront-checks/ci/`); the project's workflow may name it differently or not keep it.
   Compare it with your local snapshot of the same page, or with the same file from a local
   failing run. What is missing, empty or different on CI
   (an empty list, a placeholder card, a dialog, a different option group) is the lead.
2. **Then compare the setup** side by side:
   - theme id served and its source (CI uses the workflow's `THEME_ID` or the config, never the
     QA engineer's local choice, so the two runs may check different themes) and store (`STORE_DOMAIN`);
   - the package version CI installed against the one in `node_modules` here;
   - overlays: a region or cookie dialog can appear for CI's location and not yours;
   - parts rendered by a third-party app (rung e): an app can answer a datacentre address
     differently, or not at all;
   - "could not check" on CI only: the store blocks the runner's address. That is not a theme
     result.
3. Only when the CI page state shows the content arriving late (present but still loading) is a
   longer `timing.loadWaitSeconds` worth one try. If one try changes nothing, drop the idea.

Get CI's side from `npx storefront-checks ci --pr <n>` (below, and `reference/handover.md`).

### Reading the ci report

The report comes from the run's `diagnosis.json`, so you do not need the logs. Read it top down:

- **First line and `Run:`** — the outcome and the run link to give the person.
- **`CI:` line** — package version, environment, configured theme, signature state, page loads.
  A package version that differs from `node_modules` here is a lead in itself.
- **`Setup error:` / `Refusals (run):`** — when present, no scenario result says anything about
  the theme: go to "First" and "Then: is the store refusing the runner?" above, not to the
  scenario.
- **One line per scenario**, then a block per non-passing one: failing step, message, expected
  and received, observed values, documents with their HTTP status, the theme the page served next
  to the theme under test, refusals and server errors, failed requests and console errors of the
  failing step (store host only, at most 10), and the page snapshot as a file path with its first
  lines. Open the snapshot file and compare it with your local snapshot of the same page (step 1
  above).
- **`Local vs CI`** — the local file compared, when it was written and how old it is (a result
  from hours ago may predate your last change), then only the differences from it:
  outcome, theme served, signature state, environment, document status, refusals, first
  differing step. Each line is a rung to walk: a different theme served is a pinning,
  `THEME_ID` or local-choice difference (the report's `theme under test` line names both sources), not the scenario; a document status that differs points at the store or
  platform; identical documents and theme with a different value point at data or timing (rungs
  d and f.3). "No local result" means run the scenario locally first.
- **`Hint (rule-based, verify):`** (only on a run that is not green) — the first matching rule of a fixed list (setup error, store
  blocked the runner, different theme, document 5xx, data or timing). It is a lead; your verdict
  comes from the evidence, and the Evidence line marks each item observed or guessed.

A `Setup error:` that names HTTP 429, 403 or a challenge page counts as "the store blocks the
runner" too, although the hint names the setup error first: never push again for it.

An artifact from a package older than 0.0.13 has no `diagnosis.json`; the report says so and
shows less (no theme served, no failed requests, no snapshot). Then download the page-state
artifact by hand as in step 1.

**Record:** the CI-only difference you saw, with the run and the date, in the profile (the part's
row, or a known limitation); a CI-only overlay in the element map; a block in your report to the
person. Record a timing setting only when the CI page state showed late content and the longer
wait fixed it in three CI runs.

## Rules while you diagnose

- **State a guess only after you tried to refute it.** Name the observation that would prove the
  guess wrong, run it, then write the guess down, labelled as a guess if it survived only partly.
- **Change one thing at a time, and keep a control.** A run that passed with a setting switched
  on does not prove the setting works: check the setting was really in effect (the summary's
  status line, the signature shape facts) and compare with a run that differs in that setting
  only.
- **One clean run is one sample.** Refusals change with time and address. Say how many runs
  support a conclusion; do not conclude "the store allows this" from one clean run.
- **A server error next to a refusal is not yet a defect.** A 5xx seen shortly before a 429 can
  come and go with load. Repeat it once when the store is calm before you call it a theme or data
  defect.
- **One failing path is not a broken store.** When every path works but one answers a server
  error, report that path and its status; do not generalise to "the store is broken" or "the
  signature does not work".
- **Ask the person early** whether anything on the page is fed by an app or an outside service.
  Someone who knows the store often points at the cause faster than another guess.
- **With several CI jobs** (`parallel.jobs` above 1), read every job's result, or the comment
  `combine` wrote, which names each job that could not check or left no result. Each attempt's
  artifacts have their own name; download the attempt you are diagnosing.

## g. Decide and record

End every non-passing check with this block, then with exactly one of the outcomes below:

```text
Verdict:   theme code | store or data | the test itself | the store blocks the runner | unknown
Evidence:  what was seen (status code, page text, request, value before and after); mark each item observed or guessed
Tried:     the rungs walked, in order
Who fixes: QA engineer | theme developer | store admin | store owner | nobody (known limitation)
How:       the concrete change, or the question to ask
```

Tell the person which outcome it is, in plain words:

1. **Fixed in the project files.** The element map, the scenario's wording (with the person's
   agreement when it changes what is checked), the page choice, overlays or timing. Three runs
   must pass again.
2. **Kept as a known limitation.** The cause lies outside the theme change under test and is
   written up: a profile entry under "Known limitations" with every field filled, and the
   scenario tagged `@known-limitation:<id>` (`reference/tags.md`). Three runs: each reads
   "known limitation: passed" or "known limitation: failed", never "fail".
3. **A theme defect.** The evidence says the theme is broken. The scenario stays a normal red
   check. Write the note below.
4. **Needs a developer.** A step is missing from the package or does the wrong thing, or the
   cause is in the store's data or an app, and nothing in the project files can fix it. Leave the
   scenario out (or red, if the person wants it kept) and write the note below.

### The note for a developer (outcomes 3 and 4)

One note, in plain words a developer and a QA engineer can both read. It starts with the verdict
block above, then:

```text
<Theme defect | Needs a developer>: <what a shopper sees or what cannot be checked, one line>
Asked for: <what the QA engineer wanted checked, in their words>
Tried, in order: <each rung that ran and what it showed, one line each>
Where it fails: <feature file > scenario>, step "<step>", <n> of <n> runs; message: <first line>;
  evidence: <page names and paths, theme id, counts, local or CI, dates>
Possible ways to solve it:
  - <a missing or changed step in the storefront-checks package (name the phrase and what it must do)> (how sure: <...>)
  - <a theme fix (file path if confirmed in theme code)> (how sure: <...>)
  - <a data fix on the store (which product, collection or setting)> (how sure: <...>)
Package: storefront-checks <version>
```

Keep only the ways that apply, each with one of the four certainty words. Never put in it the
storefront password or any other secret, a session or trace, customer data, or a dump of
selectors or snapshots: name elements by their element map names.

Then:

- add the same content to the store profile under "Open questions for a developer" (dated);
- show the note to the person and **offer** to post it as a comment on the Jira ticket. Post only
  after they say yes, with whatever Jira tool this session has. If there is none, say so plainly
  and give them the text to paste.

A question you could not settle, short of a full note, also goes into the profile under "Open
questions for a developer".
