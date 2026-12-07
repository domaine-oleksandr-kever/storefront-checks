# CI

## Run it in CI

Put this file at `.github/workflows/storefront-checks.yml` in the repository root.
It assumes the project is in the folder `storefront-checks/`.

```yaml
name: Storefront checks
on: pull_request
jobs:
  checks:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    defaults:
      run:
        working-directory: storefront-checks
    env:
      THEME_ID: ${{ vars.THEME_ID }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install
      - run: npx storefront-checks install-browser --with-deps
      - run: npx storefront-checks run
        env:
          STORE_PASSWORD: ${{ secrets.STORE_PASSWORD }}
          # Only with "crawlerSignature" in the config.
          CRAWLER_SIGNATURE_INPUT: ${{ secrets.CRAWLER_SIGNATURE_INPUT }}
          CRAWLER_SIGNATURE: ${{ secrets.CRAWLER_SIGNATURE }}
      # Runs after a failed run too. With no summary.md, the comment says "No result".
      - if: always()
        run: npx storefront-checks comment --pr ${{ github.event.pull_request.number }}
        env:
          GH_TOKEN: ${{ github.token }}
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          # One name per attempt, so a re-run keeps the first attempt's evidence.
          name: failure-details-attempt-${{ github.run_attempt }}
          # The output folder starts with a dot.
          include-hidden-files: true
          # Not the whole folder: traces hold the storefront session cookie.
          path: |
            storefront-checks/.storefront-checks/summary.md
            storefront-checks/.storefront-checks/results.json
            storefront-checks/.storefront-checks/diagnosis.json
            storefront-checks/.storefront-checks/report.json
      - if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: storefront-checks-pages-attempt-${{ github.run_attempt }}
          include-hidden-files: true
          path: storefront-checks/.storefront-checks/test-results/**/error-context.md
          retention-days: 5
```

Use `npm install`, not `npm ci`: the project commits no lockfile.
Install the package over HTTPS (`git+https://…#v0.1.0`). The `github:` shorthand can resolve to SSH.

To keep one repository's runs against a store from overlapping, add a concurrency group:

```yaml
concurrency:
  group: storefront-checks-${{ vars.STORE_DOMAIN }}
  cancel-in-progress: false
```

Nothing limits runs from other repositories against the same store.

Protect `.github/workflows/` and the config with `CODEOWNERS` and required code-owner review.
A person who edits the workflow can change what CI does.

## Parallel jobs

`parallel.jobs` sets how many CI jobs share the scenarios.
Each job runs one browser and unlocks the store. More jobs shorten the wall-clock time but put more load on the store at once.
Start with 2 or 3.

How `run --shard i/N` splits the work:

1. Accessibility scans run in shard 1 only. Each scanned page counts as one unit.
2. Scenarios are sorted by feature file and name.
3. Each scenario goes to the shard with the fewest units so far; on a tie, the lowest number.

The split is the same in every job and every attempt.
Without `--out`, a shard writes to `<outputDir>/shard-i-of-N/`.
Two scenarios with the same name in one feature file stop a sharded run.
A shard with no scenario writes a green result and opens no page.

`combine` merges the shards:

- The newest attempt of each shard wins. A result from an older attempt is labelled.
- A missing shard, or a shard count that differs from `parallel.jobs`, gives "could not check".
- `--job-result` takes the CI result of the shard jobs. When it is not `success` and all results are green, the outcome is "could not check".

```yaml
name: Storefront checks
on: pull_request
jobs:
  plan:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: storefront-checks } }
    outputs:
      matrix: ${{ steps.matrix.outputs.matrix }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install
      - id: matrix
        run: echo "matrix=$(npx storefront-checks matrix)" >> "$GITHUB_OUTPUT"

  checks:
    needs: plan
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
    defaults: { run: { working-directory: storefront-checks } }
    env:
      THEME_ID: ${{ vars.THEME_ID }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install
      - run: npx storefront-checks install-browser --with-deps
      - run: npx storefront-checks run --shard ${{ matrix.shard }}/${{ strategy.job-total }}
        env:
          STORE_PASSWORD: ${{ secrets.STORE_PASSWORD }}
          CRAWLER_SIGNATURE_INPUT: ${{ secrets.CRAWLER_SIGNATURE_INPUT }}
          CRAWLER_SIGNATURE: ${{ secrets.CRAWLER_SIGNATURE }}
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: storefront-shard-${{ matrix.shard }}-attempt-${{ github.run_attempt }}
          include-hidden-files: true
          if-no-files-found: ignore
          path: |
            storefront-checks/.storefront-checks/shard-*/summary.md
            storefront-checks/.storefront-checks/shard-*/results.json
            storefront-checks/.storefront-checks/shard-*/diagnosis.json
            storefront-checks/.storefront-checks/shard-*/report.json
      - if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: storefront-pages-shard-${{ matrix.shard }}-attempt-${{ github.run_attempt }}
          include-hidden-files: true
          path: storefront-checks/.storefront-checks/shard-*/test-results/**/error-context.md
          retention-days: 5

  comment:
    needs: [plan, checks]
    if: always() && needs.plan.result == 'success'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    defaults: { run: { working-directory: storefront-checks } }
    env:
      THEME_ID: ${{ vars.THEME_ID }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install
      - uses: actions/download-artifact@v4
        with:
          pattern: storefront-shard-*
          path: storefront-checks/.storefront-checks/shards
      - run: npx storefront-checks combine --job-result ${{ needs.checks.result }}
      - if: always()
        run: npx storefront-checks comment --pr ${{ github.event.pull_request.number }}
        env:
          GH_TOKEN: ${{ github.token }}
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: failure-details-attempt-${{ github.run_attempt }}
          include-hidden-files: true
          path: |
            storefront-checks/.storefront-checks/summary.md
            storefront-checks/.storefront-checks/results.json
            storefront-checks/.storefront-checks/diagnosis.json
```

## The pull request comment

`summary.md` is the comment. `comment` finds it again by a hidden marker and updates it.
It holds:

1. A title with the counts, and the target name with `targets`.
2. A status line: `Store · Theme (source) · Run: CI or local · Crawler signature: <state> · Page loads: N`.
3. A warning or a callout when one applies. The callout names the likely cause of "could not check" and the fix.
4. One table with a row per check, sorted by check, feature and scenario. A combined run adds a Shard column.
5. With accessibility in `"report"` mode, the rules broken per page, by impact.
6. A collapsed "Failure details" block for server errors. It points at the `failure-details` artifact.

## Refusals and backoff

A 403, a 429 or a challenge page on a request a step needs makes the scenario "could not check".
The request can be a page open, a cart endpoint, or a section or product fetch for the page under test.
Other refused requests are counted separately.

1. The runner waits once: `timing.blockedBackoffSeconds`, or `Retry-After` capped at 120 s.
2. It runs that scenario one more time.
3. If the store refuses again, every remaining scenario is "not run".

Any other failure is not retried. `results.json` lists refusals under `refused` per row and `refusals` for the run.

## diagnosis.json

Every run writes `diagnosis.json` next to `results.json`. `combine` merges the shards' files.
It holds:

- Per run: environment, signature state, pauses, package version, theme and its source, page loads, setup errors, refusals and store errors.
- Per scenario: outcome, the theme the page served, and the main-frame documents with their status.
- Per non-passing scenario: the failing step, message, expected and received values, refusals, server errors, failed requests, console errors and an 8 KB accessibility snapshot.

It goes through the same redaction as the logs: no password, no signature value.

## Local run and CI run

A run is a CI run when `CI` is set to anything but empty, `false` or `0`, or when `GITHUB_ACTIONS` is `true`.
Any other run is a local run.

With `crawlerSignature` in the config:

| Run | Signature variables | `STOREFRONT_SIGNATURE` | Result | Exit |
| --- | --- | --- | --- | --- |
| local | neither set | not set | unsigned | from the checks |
| local | both set | not set | signed | from the checks |
| local | one set | not set | setup error, no page opened | 2 |
| local | any | `off` or `off-control-run` | unsigned | from the checks |
| CI | both set | not set | signed | from the checks |
| CI | one or neither set | not set | setup error, no page opened | 2 |
| CI | any | `off` | could not check, no page opened | 2 |
| CI | any | `off-control-run` | unsigned control run; never green | 1 or 2 |
| CI | any | another value | setup error, no page opened | 2 |

## Crawler signature

A Shopify crawler signature marks the runner's requests as an identified crawler.
A store that limits automated traffic is then less likely to refuse the runner. It is not a guarantee.

1. A store admin creates the signature under **Online Store > Preferences > Crawler access**. The store owner must agree.
2. Store the two values, `Signature-Input` and `Signature`, as the CI secrets `CRAWLER_SIGNATURE_INPUT` and `CRAWLER_SIGNATURE`.
3. Add the names to the config: `"crawlerSignature": { "inputEnv": "CRAWLER_SIGNATURE_INPUT", "signatureEnv": "CRAWLER_SIGNATURE" }`.
4. Set `store` to the domain the signature is for.
5. For a signed local run, export both values in the shell, in single quotes.

Rules:

- The values go only in environment variables, never in the config or a file.
- The runner adds the third header, `Signature-Agent: "https://shopify.com"`.
- Only the store's host gets the headers. Third-party hosts and a checkout on another domain never get them.
- Pages reached through a redirect go out unsigned.
- Service workers are blocked on a signed run. WebSockets and CORS preflights go out unsigned.
- Both values are replaced with `***` in all output. Traces are off on a signed run.
- The runner removes surrounding whitespace, a header-name prefix and one pair of wrapping quotes from each value.
- Swapped values or a value with several lines stop the run before any page open (exit 2).
- The expiry comes from `expires=` in `Signature-Input`, else from the config's `expires`.
- The summary warns when fewer than 14 days remain. An expired signature stops the run (exit 2).
- The runner never falls back to unsigned requests on its own.

Not verified on a real store: how Shopify treats signed requests behind the password page.

### Signature states

| Status line | Meaning |
| --- | --- |
| `not configured` | No `crawlerSignature` block. Unsigned. |
| `in use, expires on <date> (UTC)` | Signed. More than 14 days left. |
| `in use, expires in N days (on <date>, UTC)` | Signed. Fewer than 14 days left; the summary adds a warning. |
| `configured, expiry unknown (<hint>)` | Signed, but no date found. The hint says what to check. |
| `expired on <date> (UTC)` | No page opened. Exit 2. |
| `configured but the secret is missing (<variable>)` | No page opened. Exit 2. |
| `configured, but the two secrets look swapped` | No page opened. Exit 2. |
| `configured, but <variable> holds more than one line` | No page opened. Exit 2. |
| `configured, switched off for this run` | Local run with `STOREFRONT_SIGNATURE=off`. Unsigned. |
| `local run, unsigned (configured; its variables are not set on this machine)` | Local run without the variables. Unsigned. |
| `configured, switched off in the workflow (STOREFRONT_SIGNATURE=off is not allowed in CI)` | No page opened. Exit 2. |
| `unsigned control run (STOREFRONT_SIGNATURE=off-control-run)` | CI run, unsigned on purpose. Never green. |
| `configured, but STOREFRONT_SIGNATURE holds a value CI does not accept` | No page opened. Exit 2. |

With the `"browser"` transport, a signed state ends with `, signed by the browser, experimental`.

### When the signature expires

1. The reader of the summary tells the store owner. Do not edit the scenarios.
2. A store admin creates a new signature. Shopify cannot renew or extend one.
3. The repository owner replaces both secrets and updates or removes `expires` in the config.
4. The next run shows the new date in the status line.

### Signed transport

- **`"refetch"`** (default): the runner re-sends each store request through Playwright's request client, with the headers. Redirect hops stay unsigned.
- **`"browser"`** (experimental): the browser sends the request and the route adds the headers. Chromium keeps these headers on every redirect hop, to any host. The runner records such hops in `signature.carriedHops` and warns. Use it only to diagnose.

To compare, run one scenario or `status` three ways, each with its own `--out`: signed with `refetch`, signed with `browser`, and unsigned.
Set `STOREFRONT_SIGNATURE_TRANSPORT=browser` for the second and `STOREFRONT_SIGNATURE=off-control-run` for the third.
Post all three with `comment --pr <n> --file <dir>/status.md --file …`.
