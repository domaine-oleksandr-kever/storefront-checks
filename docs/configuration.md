# Configuration

The config file is `storefront-checks.config.json` in the project folder.
`storefront-checks.schema.json` describes every key; point `$schema` at it for editor hints.
`npx storefront-checks config` prints each key with the value in effect and warns about unknown keys.

## Config keys

All timing values are seconds.

| Key | Default | Meaning |
| --- | --- | --- |
| `store` | required | Store domain. `STORE_DOMAIN` overrides it. |
| `themeId` | required | Theme under test. See [Which theme a run checks](#which-theme-a-run-checks). |
| `passwordEnv` | `STORE_PASSWORD` | Name of the environment variable with the storefront password. |
| `features` | `checks/features` | Folder of the `.feature` files. |
| `elements` | `checks/elements.json` | The element map. |
| `profile` | `checks/store-profile.md` | The store profile. Commit it: the summary reads its known limitations. |
| `outputDir` | `.storefront-checks` | Results, generated tests and the session. `run --out` and `STOREFRONT_CHECKS_OUT` replace it for one run. |
| `checks.functional` | `true` | Run the Gherkin scenarios. |
| `checks.accessibility` | off | `{ pages, mode, failOn }`. One axe scan (WCAG 2.1 A and AA) per page name. |
| `checks.accessibility.pages` | `["home"]` | Page names from the element map. |
| `checks.accessibility.mode` | `"fail"` | `"fail"` fails a page on violations in `failOn`. `"report"` lists violations and never fails. |
| `checks.accessibility.failOn` | `["critical"]` | Impacts that fail a page in `"fail"` mode. |
| `checks.visual` | `false` | Not built. `true` prints a warning and changes nothing. |
| `cart.ignoreZeroPriceLines` | `false` | Leave out zero-price cart lines, for example auto-added free samples. |
| `timing.loadWaitSeconds` | `20` | After `DOMContentLoaded`, the wait for the `load` event (0–120). |
| `timing.pauseBetweenScenariosSeconds` | `10` | Pause before each test's first page open (0–120). |
| `timing.pauseBetweenPagesSeconds` | `2` | Pause before each further page open in the same test (1–120). |
| `timing.blockedBackoffSeconds` | `60` | Wait after a refused scenario (1–120). A `Retry-After` header wins, capped at 120. |
| `timing.visibleTimeoutSeconds` | `10` | Wait of `I see` and `I see the text` (1–120). |
| `timing.unsignedPauseFactor` | `2` | Multiplies both pauses on an unsigned run (1–10). A pause is capped at 120. |
| `parallel.jobs` | `1` | CI jobs that share the scenarios (1–12). See [ci.md](ci.md#parallel-jobs). |
| `crawlerSignature.inputEnv` | none | Name of the variable with the `Signature-Input` value. Required in the block. |
| `crawlerSignature.signatureEnv` | none | Name of the variable with the `Signature` value. Required in the block. |
| `crawlerSignature.expires` | none | `YYYY-MM-DD`. Used only when the value has no readable `expires=`. |
| `crawlerSignature.transport` | `"refetch"` | `"refetch"` or `"browser"` (experimental). See [ci.md](ci.md#signed-transport). |
| `targets` | none | Experimental. Named stores, each `{ store, themeId, passwordEnv, crawlerSignature }`. |

Without a `crawlerSignature` block, every run is unsigned.

With `targets`, commands take `--target <name>`. It is required when there are several targets.
A target's missing fields come from the top level.
Results go to `<outputDir>/<target>/`.
`STORE_DOMAIN` and `THEME_ID` are ignored.
All targets share one element map.

## Environment variables

| Name | Meaning |
| --- | --- |
| `STORE_PASSWORD` | Storefront password, or the name in `passwordEnv`. Set it as a CI secret. |
| `STORE_PASSWORD_<STORE>` | Store-specific password. `password --set` writes this name. |
| `STORE_DOMAIN` | Replaces `store`. |
| `THEME_ID` | Replaces `themeId`. Set it as a CI variable to check a preview theme. |
| `CRAWLER_SIGNATURE_INPUT`, `CRAWLER_SIGNATURE` | Signature values, under the names the config gives. Set them as CI secrets. |
| `STOREFRONT_SIGNATURE` | `off`: unsigned local run. `off-control-run`: unsigned CI control run. See [ci.md](ci.md#local-run-and-ci-run). |
| `STOREFRONT_SIGNATURE_TRANSPORT` | Replaces `crawlerSignature.transport` for one run. |
| `STOREFRONT_CHECKS_OUT` | Replaces `outputDir` for one run. |
| `CI`, `GITHUB_ACTIONS` | Make a run a CI run. See [ci.md](ci.md#local-run-and-ci-run). |
| `GH_TOKEN` or `GITHUB_TOKEN` | Token for `comment`. |
| `GITHUB_REPOSITORY`, `GITHUB_API_URL` | Repository and API for `comment`. GitHub Actions sets them. |

`<STORE>` is the store handle in upper case, every other character turned into `_`.
The handle is the part before `.myshopify.com`, or the whole host of a custom domain.
Example: `example-store.myshopify.com` gives `STORE_PASSWORD_EXAMPLE_STORE`.

## Password lookup

A command that opens the store takes the first value that is set and not empty:

1. The environment variable `STORE_PASSWORD_<STORE>`.
2. The environment variable named by `passwordEnv`.
3. `STORE_PASSWORD_<STORE>` in `.storefront-checks.env`.
4. The `passwordEnv` name in `.storefront-checks.env`.

`password --set` writes `.storefront-checks.env` next to the config, with mode 600.
It needs a real terminal and takes no password argument, so an agent cannot fill it in.
It refuses when git tracks the file. It adds the file to `.git/info/exclude` when nothing ignores it.
The file holds `NAME=value` lines. One pair of wrapping quotes is removed.

## Which theme a run checks

A run takes the first of these:

| Run | Source | `themeSource` |
| --- | --- | --- |
| local or CI | `THEME_ID` in the environment | `workflow` |
| local only | the local choice in `.storefront-checks.env` | `local choice` |
| local or CI | `themeId` in the config | `config` |

`theme --set <id>` saves the local choice as `THEME_ID_<STORE>`. `theme --use-config` removes it.
A CI run never reads the local choice. A local choice that is not all digits is ignored.
With `targets`, `THEME_ID` is ignored.
Every run prints the theme and its source. The summary's status line repeats it.

## Store profile

`checks/store-profile.md` is for people. The runner reads one part of it.
A known limitation is a level-3 heading `### <id>: <one line>` under `## Known limitations`.
See [steps.md](steps.md#known-limitation).
