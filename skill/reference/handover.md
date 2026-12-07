# Handing the files over

Offer three choices and **send nothing before the person chooses**. Whatever they choose, the
store profile travels with the feature files: a `@known-limitation` tag without its profile entry
fails the run.

1. **Open a draft pull request** (below).
2. **Attach to the Jira ticket** (the key asked at the start, `reference/ticket.md`): the
   `.feature` file(s), the element map, the store profile and `.storefront-checks/summary.md`
   (from the stability run, so it covers the new scenarios only; say so), plus a short comment with the retelling from SKILL.md step 8.
   No CI runs these files there: say plainly that they were run on this machine only and are
   untested in CI. A developer note from the diagnosis is offered as its own comment (post only
   after a yes).
3. **Keep them locally:** nothing leaves the machine; say where the files are. Only if the person
   asks, run the whole features folder once locally (SKILL.md step 7, "Stability").

**Read the signature status line first** (under the summary's title). When it says `expired on
<date>` or `configured but the secret is missing`, no page was opened and the scenarios are not
at fault: do not edit them, do not push and do not trigger CI. Tell the person plainly what has to
happen (a store admin creates a new signature, Shopify does not allow renewing one, and both
secrets are replaced; or which variable to set and where), and write the developer note from
`reference/diagnosis.md` rung g with that cause. A local commit of the files is fine, on a new
branch picked as in step 1 below and without a push.

**When the store is blocking the runner** (a "could not check" from a refusal, see
`reference/diagnosis.md`, "First"): do not push, do not open or update a pull request, and do not
trigger CI, because a CI run would hit the same store again. Say plainly that the store refused
the runner, so the checks could not run and say nothing about the theme. Write the developer note
from `reference/diagnosis.md` rung g ("Needs a developer: the store refuses automated checks")
and offer it for the Jira ticket. A local commit of the files on a new branch picked as in step 1
below, without a push, is fine, so the work is not lost; say that nothing left the machine.

Use whatever Jira or GitHub tools this session has (a Jira connector that can attach files or
comment; the `gh` CLI or a GitHub connector). If the chosen route has no tool here, say so plainly
and fall back to option 3. Never attach or commit `.storefront-checks/` (results, traces,
`auth.json`): traces and the session hold the unlocked storefront session.

## The pull request, and waiting for its check

1. **Pick the branch yourself.** Never commit a new check onto the branch the QA engineer happens
   to be on, and never add it to an existing pull request, unless they ask for exactly that (an
   open pull request from the current branch is not a third choice). Run `git fetch origin`, then
   `npx storefront-checks branch --show` (read-only): it prints the current branch, the default
   branch, the main-line branches (`main`, `master`, `develop` and the default), whether the
   current one is main-line, whether the config is here and on which remote main-line branches.
   - **Current branch is main-line:** say one line, "I create branch `<name>` from `<current>` and
     open a draft pull request into `<current>`.", run `git pull --ff-only` (if it fails, stop and
     say why), create the branch and go on.
   - **Any other branch:** stop and ask: "You are on `<current>`. Where should the new check
     start? 1. From `<default>` (recommended): I switch to it, update it and branch from there.
     2. From `<current>`: the pull request goes into `<current>`." Wait for the answer. For 1,
     update with `git pull --ff-only` after the switch (on failure, stop and say why). For 2,
     `<current>` must exist on the remote; if it does not, say so and ask. When the default
     branch is unknown or there is no current branch (detached HEAD), ask which branch to start
     from instead.
   - **Before switching, check the config on the chosen branch** (`config on remote`; for the
     current branch, `config here`). If it is missing there, say the checks are not set up on
     that branch, name the branch where they are, and ask; do not switch, and never start project
     setup on your own.
   - **Switching:** the new check's files (new or modified feature file, element map, store
     profile) travel with it. Leave every other changed file exactly as it is. If git refuses the
     switch, name the files that block it and stop. When they are the check's own files, say so
     and ask (starting from `<current>` avoids the switch). When they are other files (for
     example left over from an earlier run), offer: 1. "I commit these files on `<current>` for
     you" (list them by name first; commit only after a yes, no push); 2. the QA engineer deals
     with them; 3. you do the new check in a separate git worktree (say that the package install
     and the password step repeat there). Never stash, reset or discard their files.
   - **Branch name:** `test/<ticket key>-<short-slug>` when a ticket key is known, else
     `test/storefront-<short-slug>`; if it exists, add `-2`.
   - **Commit only the check's own files**, staged by path (feature file, element map, store
     profile), never `git add -A` or `git add .`. When other files are changed, say in one line
     that N other changed files were left untouched. Push, and open a **draft** pull request whose
     base is the branch the new branch was created from, with the retelling as the description.
     Name the base in the line that gives the link (step 3).
2. **Check there is a check.** The repository needs the storefront-checks workflow
   (`.github/workflows/`, see the package README, "Run it in CI"). If there is none, say that no
   check will run on the pull request, so the files are tested on this machine only, and stop.
3. **Wait for it with one command.** Estimate N, in minutes, as the duration of your final local
   run plus 3 (rounded up). Tell the person in one line: "Pull request: `<link>` into `<base>`.
   Waiting for the pull request checks (about N minutes)." Then run:

   ```bash
   mkdir -p .storefront-checks; npx storefront-checks ci --pr <n> --wait --timeout <2N, at least 20> > .storefront-checks/ci.log 2>&1; echo "exit $?"
   ```

   It finds the workflow's run for the pull request's head commit (`--workflow "<name>"` when the
   project's workflow is not named `Storefront checks`), waits, downloads the run's artifacts into
   `.storefront-checks/ci/<run id>/` and prints a compact report. Read `.storefront-checks/ci.log`;
   it is short. The wait may go to a subagent (SKILL.md, "Delegating mechanical work", brief B).
   Run it in the background if your shell limits how long a command may run (the wait
   can take longer than that limit), and read the log when it exits. Never poll CI another way
   while it waits. Without `gh` (it says so, exit 2) but
   with a GitHub connector, read the pull request's checks every few minutes, no faster, and the
   bot's comment (hidden marker `<!-- storefront-checks:summary`); with no GitHub tool at all, say
   plainly that you cannot see the check and the person should look at the pull request's comment.
   In the report after it, always name both themes: "Checked locally on theme <id> (<name>); the
   pull request run checks theme <id> (<name>), the one the workflow passes." They may be the same
   or differ. Take the local one from `theme --show` and the pull request's from the `ci` report.
4. **Act on the exit code.**
   - **0, green:** tell the person it is done, with the link, in two or three lines. Then the
     ticket comment and the ready-for-review question: SKILL.md step 10, `reference/ticket.md`.
   - **2 and the report says it timed out:** give the run link from the report, say the check has
     not finished, and stop. Do not push and do not start the check again.
   - **2 for any other reason** (no run found, setup error, the store blocked the runner): read
     the report's setup errors and hint, and go to step 5 without changing any file.
   - **1, or 2 with non-passing scenarios:** go to step 5.
5. **Diagnose before you edit anything.** Do **not** edit the scenario first. Read the report
   ("Reading the ci report" in `reference/diagnosis.md`): the failing step, expected and received,
   documents and their status, the theme served, refusals, failed requests and console errors, the
   snapshot's first lines (open the snapshot file for the rest), and the "Local vs CI" block, which
   lists only what differs. Walk the rungs of `reference/diagnosis.md` that those differences point
   to, starting at **rung f**, and end with the verdict block (Verdict / Evidence / Tried / Who
   fixes / How). The report's last line is a rule-based hint: treat it as a lead to check, not as
   the verdict.
6. **At most one corrective push per failure cause.** When the verdict is "the test itself" and
   the fix lives in the project files, fix it, run it locally again, commit, push to the branch of
   the pull request you opened, and go back to step 3 once. If the same cause fails again, or the cause is outside the
   project files, stop: tell the person a developer is needed, show the note from rung g with the
   pull request link, add it to the profile's open questions, and offer to post it on the Jira
   ticket (post only after a yes; with no Jira tool, give the text to paste).
7. **Never push again when the verdict is "the store blocks the runner"** (the hint says "the
   store blocked the runner", a setup error names HTTP 429, 403 or a challenge, or a CI-only
   "could not check" comes from a refusal or challenge). It is
   not a failure of the files, and another run would hit the same store. Say so, write the note
   from rung g, and stop; do not re-run the check to see if it clears.

A local pass is not a CI pass: stores refuse unsigned traffic from CI runner addresses after far
fewer page loads than from a laptop, so report the CI result as the result.
