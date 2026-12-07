# storefront-checks

storefront-checks runs checks against a password-protected Shopify storefront, pinned to one theme.
It is a thin layer over Playwright, playwright-bdd and axe-core.
Functional checks (Gherkin scenarios) and accessibility checks work; visual comparison is not built.

The package holds the steps ("I open page", "I add the product to the bag").
Your project holds the scenarios and the element map: page paths and how to find each named element.

## How one check flows

```mermaid
flowchart LR
  F["Scenario<br/>checks/features/*.feature"] --> R["storefront-checks run"]
  E["Element map<br/>checks/elements.json"] --> R
  R -->|"unlock, pin the theme, run one browser"| S["Storefront"]
  R --> O["summary.md, results.json,<br/>diagnosis.json"]
  O -->|"comment --pr"| P["One pull request comment"]
```

## Set up a project

Put the project in its own folder, for example `storefront-checks/` in the theme repository.
Do not put it in the theme root.

1. Install the package from a tag, over HTTPS:
   `npm install git+https://github.com/domaine-oleksandr-kever/storefront-checks.git#v0.1.0`
2. Add `.gitignore` with `node_modules/`, `package-lock.json`, `.storefront-checks/` and `.storefront-checks.env`.
3. Write `storefront-checks.config.json`:

   ```json
   {
     "$schema": "./node_modules/storefront-checks/storefront-checks.schema.json",
     "store": "example-store.myshopify.com",
     "themeId": "123456789012",
     "checks": { "functional": true, "accessibility": { "pages": ["home"], "mode": "report" } }
   }
   ```

4. Write `checks/elements.json` and the scenarios in `checks/features/`.
   Write the store profile `checks/store-profile.md`.
   See [docs/steps.md](docs/steps.md).
5. Copy the workflow from [docs/ci.md](docs/ci.md) to `.github/workflows/storefront-checks.yml` in the repository root.
6. Add the repository secret `STORE_PASSWORD`.
   With a crawler signature, also add the secrets `CRAWLER_SIGNATURE_INPUT` and `CRAWLER_SIGNATURE`.
   To check a preview theme, set the repository variable `THEME_ID`. It overrides `themeId`.
7. Install the Claude Code skill and commit the folder it writes:
   `npx storefront-checks skill --install`

After each tag change, delete `package-lock.json` and `node_modules/`, then run `npm install`.
Then run `skill --install` again and commit the skill folder.

## Run locally

```sh
npm install
npx storefront-checks install-browser
npx storefront-checks password --set   # once; type the password yourself
npx storefront-checks run
```

To watch one scenario in a visible browser: `npx storefront-checks run --show --grep "<scenario>"`.
Results go to `.storefront-checks/`.

## Commands

| Command | What it does |
| --- | --- |
| `run` | Generates tests from the feature files, runs them and writes the results. |
| `steps` | Prints every step phrase and the element names each step group needs. |
| `snapshot <page>` | Prints discovery facts and an ARIA snapshot of one page. |
| `status <page>...` | Opens each page once and prints how the store answered. |
| `config` | Prints every config key with the value in effect. |
| `password` | Says where the store password comes from; `--set` saves it. |
| `theme` | Shows or sets which theme a local run checks. |
| `matrix` | Prints the GitHub Actions matrix for `parallel.jobs`. |
| `combine` | Merges the results of parallel jobs into one summary. |
| `comment --pr <n>` | Posts or updates the pull request comment. |
| `ci --pr <n>` | Reads the CI run of a pull request and explains a red result. |
| `clean` | Deletes the saved session, traces, walkthrough and page-load log. |
| `budget` | Prints the page opens of the last 10 minutes and of this work session. |
| `skill` | Checks or installs the Claude Code skill. |
| `branch` | Prints branch facts for the skill's handover. |
| `install-browser` | Installs the Chromium build that Playwright expects. |

Flags and exit codes: [docs/commands.md](docs/commands.md).

## Result states

Each scenario and accessibility page gets one state. The run's exit code comes from all states.

| State | Meaning | Exit code |
| --- | --- | --- |
| pass | The check passed. | 0 |
| fail | The check failed, or a tag is misused. | 1 |
| could not check | The store refused (403, 429, challenge), served another theme, or the setup failed. It says nothing about the theme. | 2 if nothing failed |
| expected to fail | A `@pending` scenario failed. | 0 |
| pending now passes | A `@pending` scenario passed. Remove the tag. | 1 |
| known limitation: failed or passed | A `@known-limitation:<id>` scenario ran. The store profile gives the reason. | 0 |
| not run | Skipped after `--max-failures`, or after the run stopped on refusals. | no change |

## Store safety

- The runner changes nothing on the store except the cart of its own session.
- No step logs in or goes past the checkout page. Do not type personal data into a field.
- One browser per job. `run` refuses `--workers`, `-j` and `--fully-parallel`.
- A pause comes before every page open. An unsigned run pauses longer.
- The runner never disguises the browser and never tries to get past a challenge.
- A 403, 429 or challenge gets one backoff and one retry. Then the run stops.
- A Shopify crawler signature identifies the runner to the store. See [docs/ci.md](docs/ci.md#crawler-signature).

## Reference

| Topic | File |
| --- | --- |
| Config keys, environment variables, password and theme lookup | [docs/configuration.md](docs/configuration.md) |
| Steps, element map, tags, "What the matching steps match" | [docs/steps.md](docs/steps.md) |
| Commands, flags, exit codes, output files, watching a run | [docs/commands.md](docs/commands.md) |
| "Run it in CI", parallel jobs, the pull request comment | [docs/ci.md](docs/ci.md) |
| "Crawler access signature", "Signed transport" | [docs/ci.md](docs/ci.md#crawler-signature) |
| Diagrams of the structure | [ARCHITECTURE.md](ARCHITECTURE.md) |

The `docs/` folder ships in the package, so the `docs/` links also work in `node_modules/storefront-checks/`.
