# Architecture

This page shows how storefront-checks fits together. Exact keys, commands and rules are in [docs/](docs/).

## The idea

A QA engineer says in plain words what to check.
The Claude Code skill writes the scenario and the element map, runs them locally and opens a pull request.
CI runs the scenarios against the store and leaves one comment on the pull request.

```mermaid
flowchart LR
  A["QA engineer's words"] --> B["Skill<br/>storefront-scenario"]
  B --> C["Scenario and element map"]
  B --> E["Local runs<br/>three passes and one negative proof"]
  C --> F["Draft pull request"]
  E --> F
  F --> G["CI: storefront-checks run"]
  G --> H["One PR comment<br/>updated in place"]
```

The skill writes only the project's files. The package runs, paces and reports.

## Who holds what

```mermaid
flowchart TB
  subgraph PKG["Package"]
    P1["Steps, pacing, reports, CLI, skill"]
  end
  subgraph PRJ["Project repository"]
    R1["Config, scenarios, element map,<br/>store profile, workflow, installed skill"]
  end
  subgraph LOC["QA engineer's machine"]
    L1[".storefront-checks.env<br/>password and theme choice"]
  end
  subgraph SEC["CI secrets and variables"]
    C1["STORE_PASSWORD, crawler signature,<br/>THEME_ID"]
  end
  PRJ -->|"uses"| PKG
  LOC -->|"read by local runs"| PKG
  SEC -->|"passed as env by the workflow"| PKG
```

| Value | Where it lives | Committed |
| --- | --- | --- |
| Store, theme, timing, `parallel.jobs` | `storefront-checks.config.json` | yes |
| Scenarios, element map, store profile | `checks/` | yes |
| Password and theme choice on a laptop | `.storefront-checks.env`, mode 600 | no |
| Password and signature in CI | repository secrets | no |
| Results, session, traces | `.storefront-checks/` | no |

## Life of one run

```mermaid
sequenceDiagram
  participant R as Runner
  participant S as Store
  participant F as Output folder
  R->>S: Reachability check
  R->>S: Unlock with the password
  R->>S: Reopen the theme-pinned URL and compare Shopify.theme.id
  Note over R: Clear the cart cookie and save the session
  loop Each scenario and accessibility scan, one at a time
    Note over R: Pause before every page open
    R->>S: Open pages, click, read /cart.js
    alt Store answers 403, 429 or a challenge
      Note over R: Wait once, then run the scenario again
      alt Refused again
        Note over R: Could not check, the rest is not run
      end
    end
  end
  R->>F: summary.md, results.json, diagnosis.json, report.json
```

If reaching or unlocking the store fails, no scenario runs and every row says "not run: the setup failed".
Only a refused scenario runs again.

## States of one scenario

```mermaid
stateDiagram-v2
  state "could not check" as CouldNotCheck
  state "expected to fail" as ExpectedToFail
  state "pending now passes" as PendingNowPasses
  state "known limitation" as KnownLimitation
  [*] --> Running
  Running --> Pass: passed
  Running --> Fail: failed
  Running --> Refused: 403, 429 or challenge
  Refused --> Running: one backoff, one retry
  Refused --> CouldNotCheck: refused again
  Running --> ExpectedToFail: pending and failed
  Running --> PendingNowPasses: pending and passed
  Running --> KnownLimitation: tagged known-limitation
```

Pass, expected to fail and known limitation keep the run green.
Fail and pending now passes make it red. Could not check exits 2 when nothing failed.

## Parallel jobs

```mermaid
flowchart TD
  C["Config: parallel.jobs = N"] --> M["matrix"]
  M --> J1["Job 1: run --shard 1/N<br/>scans and fewer scenarios"]
  M --> J2["Job 2: run --shard 2/N"]
  M --> JN["Job N: run --shard N/N"]
  J1 --> A["Artifacts per shard and attempt"]
  J2 --> A
  JN --> A
  A --> CB["combine --job-result"]
  CB --> Q{"Every shard has a result?"}
  Q -->|"yes"| O["Outcome from the rows"]
  Q -->|"no"| NC["Could not check"]
  O --> PC["One PR comment with a Shard column"]
  NC --> PC
```

Each job runs one browser and unlocks the store. A missing shard is never shown as green.

## After the push

```mermaid
flowchart TD
  P["Push to the pull request branch"] --> W["ci --pr n --wait"]
  W --> R["Download artifacts, read diagnosis.json"]
  R --> X{"Exit code"}
  X -->|"0"| G["Tell the QA engineer"]
  X -->|"2, timed out"| TO["Give the run link and stop"]
  X -->|"1, or 2 with a cause"| D["Report and rule-based hint"]
  D --> Y{"Verdict"}
  Y -->|"store blocks the runner"| STOP["Stop. Note for a developer"]
  Y -->|"the test, first time"| FIX["Fix project files, one corrective push"]
  FIX --> P
  Y -->|"same cause again, or outside the project"| DEV["Stop. Note for a developer"]
```

The skill treats the hint as a lead. The verdict comes from the evidence.
The `ci` command makes no request to the store.

## Not built

- Visual checks. `checks.visual` prints a warning and does nothing.
- Accessibility results that show only what a change introduced.
- A per-store limit across pull requests and repositories.
- A fixed egress address that the store owner allows.
