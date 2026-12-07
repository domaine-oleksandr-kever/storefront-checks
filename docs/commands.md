# Commands

Run each command as `npx storefront-checks <command>` from the project folder.
With `targets` in the config, add `--target <name>`.
A usage error or a config error exits 2.

## run

```
run [--out dir] [--shard i/N] [--keep-session] [--show [--slow ms]] [--walkthrough] [playwright args]
```

Generates tests from the feature files, runs them one at a time and writes the results.

| Flag | Meaning |
| --- | --- |
| `--out dir` | Write the results to `dir`. |
| `--shard i/N` | Run only this job's share. See [ci.md](ci.md#parallel-jobs). |
| `--keep-session` | Reuse a saved session younger than 30 minutes, and keep it. Local use. |
| `--show` | Local only. Runs a visible browser and outlines each element before the step acts. |
| `--slow ms` | Pause per step with `--show`: 0–3000, default 1000. |
| `--walkthrough` | Writes the walkthrough without a visible browser, also in CI. |
| Playwright arguments | For example `--grep "bag"`, `--headed`, `--repeat-each 3`, `--max-failures=1`. |

`run` refuses `--workers`, `-j` and `--fully-parallel` (exit 2). On a signed run it refuses `--trace`.
With `--grep`, accessibility scans run only when the pattern contains the word `accessibility`.
`--show` skips accessibility scans. In CI it exits 2; use `--walkthrough` there.
A page open waits up to 15 s for `DOMContentLoaded`, then up to `timing.loadWaitSeconds` for `load`.
A browser action gives up after 15 s. A test times out after 90 s, or 300 s with `--show`.

Exit codes: 0 all passed, 1 a check failed or a `@pending` scenario passed, 2 could not check and nothing failed.

### Output files

Results go to `outputDir` (default `.storefront-checks/`):

| File | Holds |
| --- | --- |
| `summary.md` | The pull request comment. See [ci.md](ci.md#the-pull-request-comment). |
| `results.json` | Every row, with `observed` values, `documents`, `refused`, `storeErrors` and `signature`. |
| `diagnosis.json` | Compact evidence that `ci` reads. See [ci.md](ci.md#diagnosisjson). |
| `report.json` | Playwright's report with the full errors. |
| `test-results/` | Per failed test: a trace and `error-context.md`, the page state at failure. |
| `axe-<page>.json` | Every accessibility violation of one page. |
| `page-loads.jsonl` | One line per page load. |
| `walkthrough/walkthrough.html` | One screenshot per step, with `--show` or `--walkthrough`. |

Traces hold the session cookie. Keep them out of shared artifacts.
The run deletes the saved session (`auth.json`) at the end, unless `--keep-session` is set.

### Walkthrough

The walkthrough lists each scenario's steps with a screenshot, the outcome and the value an assertion saw.
A scenario gets at most 40 screenshots.
The unlock and any step on the `/password` page are never captured.
The page loads nothing from the internet. Zip the folder to share it.
A run without `--show` or `--walkthrough` leaves the last walkthrough in place.
A CI run with a crawler signature writes no walkthrough.

## snapshot

```
snapshot <page or /path> [--out file] [--within css] [--click target]... [--headed] [--keep-session]
```

Unlocks the store, opens one page on the pinned theme and closes overlays.
It prints discovery facts: theme served, product forms, dialogs, live regions and cart lines.
Then it prints an ARIA snapshot.
`--click` takes an element name or `role:name regex`. It can repeat. Each click waits 2.5 s.
`--within css` limits the ARIA snapshot. `--out file` writes the output to a file.
`--keep-session` reuses and keeps the saved session.
Exit codes: 0 done, 1 an error on the page, 2 could not check (refusal, challenge or signature).

## status

```
status <page or /path>... [--out dir]
```

Unlocks the store like a run and opens each page once, at most 12.
It prints one row per page: final path, status, signed or not, transport, error or challenge page, title, and store answers of 400 or more.
It writes `status.json` and `status.md`.
Exit codes: 0 every document below 400, 1 otherwise, 2 on a 403, 429 or challenge. After a 2, no page opens.

## config

Prints every key with the value in effect, whether it is the default, and its meaning.
Exit codes: 0 valid, 1 unknown keys, 2 invalid config.

## password

```
password [--check | --set | --clear]
```

| Flag | Meaning | Exit codes |
| --- | --- | --- |
| `--check` (default) | Says whether the password is set and where from. Never prints it. | 0 set, 1 missing |
| `--set` | Saves the password from a masked prompt. Needs a real terminal. | 0 saved, 1 cancelled or empty, 2 no terminal or file tracked by git |
| `--clear` | Removes this store's line from `.storefront-checks.env`. | 0 |

Do not use `--check` as a CI gate. `run` stops with a clear message when the password is missing.

## theme

```
theme [--show [--json] | --set <id> | --use-config | --use-published | --name [<id>...]]
```

| Flag | Meaning |
| --- | --- |
| `--show` (default) | Prints the config theme, the local choice, the theme a run would use and cached names. Opens no page. |
| `--set <id>` | Saves the local choice. Digits only. |
| `--use-config` | Removes the local choice. |
| `--use-published` | Opens the store, reads the published theme and saves it as the local choice. |
| `--name [<id>...]` | Prints `id — name` per theme. A name not in the cache costs one page open. |

Exit codes: 0 done, 2 a usage error or could not check.
`--use-published` and `--name` stop at the first 403, 429 or challenge with exit 2.

## matrix

Prints the GitHub Actions matrix for `parallel.jobs` as one JSON line, for example `{"shard":[1,2,3]}`.
Needs no store and no secret.

## combine

```
combine [--in dir] [--out dir] [--job-result success|failure|cancelled|skipped]
```

Reads every shard's `results.json` under `--in` and writes one `summary.md` and `results.json` to `--out`.
Both default to the output folder. Exit codes as for `run`. See [ci.md](ci.md#parallel-jobs).

## comment

```
comment --pr <n> [--file f]...
```

Posts `summary.md` on pull request `<n>`, or updates the comment with the same hidden marker.
`--file` (repeatable) posts several `summary.md` or `status.md` files in one comment.
A missing file shows "No result" and the command exits 2 after posting.
It needs `GH_TOKEN` or `GITHUB_TOKEN`, and `GITHUB_REPOSITORY`.
Exit codes: 0 posted, 2 a token or repository missing, or a file missing.

## ci

```
ci --pr <n> [--wait] [--timeout minutes] [--workflow "name"] [--json]
```

Reads the latest storefront-checks run of a pull request through the `gh` CLI and explains a red one.
It makes no request to the store.

| Flag | Meaning |
| --- | --- |
| `--wait` | Polls every 30 s until the run completes. |
| `--timeout minutes` | Stop waiting after this time. Default 20. |
| `--workflow "name"` | Workflow name. Default `Storefront checks`. |
| `--json` | Prints the report as JSON. |

It downloads the artifacts to `<outputDir>/ci/<run id>/` and reads `diagnosis.json`.
It prints the outcome, one line per scenario and the evidence of each non-passing scenario.
With a local result, it adds a "Local vs CI" block with the differences.
A red run ends with a rule-based hint. Treat the hint as a lead, not a verdict.
Exit codes: 0 green, 1 a scenario failed, 2 could not check, no run, `gh` missing, or timed out.
Green results from a workflow that did not succeed also give 2.

## clean

Prints the logged page loads.
Then it deletes the saved session, `test-results/`, `walkthrough/` and `page-loads.jsonl`, and lists what it kept.

## budget

```
budget [--reset]
```

Local only. Prints the page opens of the last 10 minutes and of the current work session.
A work session starts after 30 minutes without a `run`, `snapshot`, `status`, `theme` or `budget` command.
`--reset` starts a new session now. In CI it exits 2.

## skill

```
skill [--check | --install]
```

`--install` replaces `<repo root>/.claude/skills/storefront-scenario/` with the package's `skill/` folder.
Commit that folder. Claude Code does not read skills from `node_modules`.
`--check` (default) compares the two.
Exit codes: 0 same or installed, 1 different or missing, 2 outside a git repository.

## branch

```
branch [--show]
```

Read-only. Prints the current branch, the default branch, the main-line branches and whether the current branch is one.
It also says where the config is and lists open pull requests from this branch (through `gh`).
Exit 2 outside a git repository.

## steps

Prints every step phrase and the element names each group needs. Needs no project.

## install-browser

```
install-browser [--with-deps]
```

Installs the Chromium build that this package's Playwright expects.
