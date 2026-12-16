---
name: whatsubb-workflow
description: Entry point for any WhatSubb feature or bug task. Use when asked to build, change, or fix anything tied to a Feature List code (C-xx or O-xx), when a GitHub Issue for WhatSubb is assigned, or before writing any WhatSubb application code. Routes to the test-first, money-rules, review and PR skills in order.
---

# WhatSubb task workflow

WhatSubb is a web app only (Next.js). There is no separate mobile app; "mobile" means the web app at 320 px and up.

## Source of truth

- Use the [WhatSubb Roadmap](../../../outputs/whatsubb-roadmap.md) for delivery order and the WhatSubb Feature List (Google Doc) for requirements. Feature and bug tasks name a C-xx or O-xx code.
- Work item: one GitHub Issue per code or sub-slice, titled `[C-03] <short name>`.
- Money and date formulas: load `whatsubb-money-rules`.
- If a request has no code, stop and ask for it to be added to the Feature List first.

## Stages

Run in order. Do not skip a stage; each ends with the listed output.

| # | Stage | Skill to load | Output | Gate |
|---|---|---|---|---|
| 1 | Read the Issue and the Feature List row | none | Restated acceptance criteria in the Issue | Criteria are concrete |
| 2 | Orient | `codebase-orientation` (only for an area not touched before) | Files, existing tests, commands | none |
| 3 | Test plan | `whatsubb-test-first` | Test plan comment on the Issue | **Human approves the test plan** |
| 4 | Plan | `writing-plans` (the Claude Code version) | Short task list, each task tied to a test from stage 3 | none for one-file work; human approval when touching DB migrations or auth |
| 5 | Build red → green | `tdd`, plus `whatsubb-money-rules` for money/date code | Commits where each test went red, then green | Every test seen failing for the right reason before its code |
| 6 | Verify locally | none | Command output pasted into the PR | All commands below pass |
| 7 | PR | `pr` | PR into `develop` linked to the Issue | CI "Quality" green |
| 8 | Review | `whatsubb-review` | Standards + Spec findings | 1 human approval |
| 9 | Close | none | Issue closed with PR link; Feature List status updated | none |

UI work in stage 5 may also load `impeccable`. A bug found at any stage goes through `diagnosing-bugs`, and the fix starts with a failing regression test.

## Verify commands (stage 6)

```
npm run test:unit
npm run test:bdd
npm run test:types
npm run build
npm run test:e2e           # when UI changed
npm run test:integration   # when apps/api or migrations changed
```

## Branches

- Branch from `develop`: `feature/C-03-billing-cycles`, `fix/C-08-paid-date-shift`.
- PRs target `develop`. Only a milestone release merges `develop` into `main`.
- Commit, push, open a PR or merge only when the user asks.

## Data

Use synthetic data in tests, traces and demos. Never paste real account numbers, emails or receipts.
