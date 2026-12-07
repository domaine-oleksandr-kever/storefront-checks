# Setting up a project

Only when the folder has no `storefront-checks.config.json`. Ask the person for two facts and do
the rest yourself:

- the store domain, for example `your-store.myshopify.com`;
- the theme id under test (a number from the theme editor URL or the preview link).

Never ask for the password itself; the person saves it themselves with
`npx storefront-checks password --set` (SKILL.md, "Before you start", step 2).

The project is its own folder. In a theme repository it is a **subfolder**, for example
`storefront-checks/`, never the theme root, and the theme's own `package.json` is not touched.
Create everything below inside that folder:

1. `package.json` with this package as its only dependency, installed from the source the team
   uses, and run `npm install`. From a git tag, use the HTTPS form, which works on CI runners
   without SSH keys: `"storefront-checks": "git+https://github.com/<owner>/<repo>.git#<tag>"`.
   The `github:` shorthand can resolve to `git+ssh`. No lockfile is committed in this draft:
   the package pins its own dependency versions, and CI runs `npm install`, not `npm ci`.
2. `storefront-checks.config.json`:

   ```json
   {
     "$schema": "./node_modules/storefront-checks/storefront-checks.schema.json",
     "store": "<store domain>",
     "themeId": "<theme id>",
     "passwordEnv": "STORE_PASSWORD",
     "features": "checks/features",
     "elements": "checks/elements.json",
     "checks": { "functional": true, "accessibility": false, "visual": false },
     "cart": { "ignoreZeroPriceLines": true }
   }
   ```

   `ignoreZeroPriceLines` leaves free lines out when the cart is read; keep it on unless the
   check is about free items. Leave `parallel.jobs` at its default of 1 while you write and
   debug scenarios; more jobs only split a long CI run, and every job adds its own load on the
   store at the same time. `npx storefront-checks config` prints every key, its value in effect,
   its default and what it does: use it to check the file instead of guessing defaults.
3. `checks/elements.json` with `{ "pages": { "home": "/" }, "elements": {} }`.
4. `checks/store-profile.md`, the store profile, from the template in
   `reference/store-profile.md`, with the store domain, the theme id and today's date filled in.
   It is committed with the scenarios (a `@known-limitation` tag needs its entry there). Another
   path goes in the config as `"profile": "<path>"`.
5. An empty `checks/features/` folder.
6. A `.gitignore` with four lines, `node_modules/`, `package-lock.json`,
   `.storefront-checks/` (results, generated tests and the saved session go there) and
   `.storefront-checks.env` (the store password saved by `password --set`).
7. The browser: `npx storefront-checks install-browser`.
8. The skill, for everyone who clones the repository: `npx storefront-checks skill --install`
   copies this skill into `<repo root>/.claude/skills/storefront-scenario/`. Commit that folder
   with the project files; a QA engineer then needs no install step. `skill --check` says whether
   the committed copy matches the installed package.

**Optional: crawler signature.** Ask whether the store has a Shopify crawler signature (Online
Store > Preferences > Crawler access) for the store's domain, or whether the store owner wants
one; a store admin creates it, and it changes the store's settings. Never ask the person to paste
the values into the chat or into any file. They add them as repository secrets named
`CRAWLER_SIGNATURE_INPUT` and `CRAWLER_SIGNATURE` for CI, where the signature is then required. On
their machine nothing is needed: without the two variables a local run is unsigned, with longer
pauses. Only someone who wants signed local runs exports both in the shell (single-quoted). You add only the names and the expiry date to the config:
`"crawlerSignature": { "inputEnv": "CRAWLER_SIGNATURE_INPUT", "signatureEnv": "CRAWLER_SIGNATURE", "expires": "YYYY-MM-DD" }`,
set `store` to the domain the signature is for, and record it in the profile's rate limiting
row. The README section "Crawler access signature" has the rest.

If the storefront is slow to run its scripts (controls that do nothing when clicked right after
the page opens, on every run), the config's `"timing": { "loadWaitSeconds": <n> }` (default 20)
sets how long a page open waits for them. Raise it only on that evidence; it does not fix a part
of the page that never arrives (`reference/diagnosis.md`, rung f).

Check it works with one snapshot of the home page (`--keep-session`). The first line must show
the expected theme; note the theme in the profile's "What the storefront is made of".

**Bumping the package tag.** Changing the tag in `package.json` is not enough on a machine that
installed an older one: the local, git-ignored `package-lock.json` pins the old commit and
`npm install` keeps it. Delete `package-lock.json` and `node_modules/`, run `npm install`, and
confirm the new version with `npm ls storefront-checks`. `run` and `snapshot` warn when the tag in
`package.json` differs from the installed version.
Then run `npx storefront-checks skill --install` and commit the updated skill folder.
