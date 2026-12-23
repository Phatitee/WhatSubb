# Working on WhatSubb

Applies to this repository. Human setup and runnable commands are in the [README](README.md).

WhatSubb is a web app only; there is no separate mobile app. "Mobile" means the web app at 320 px wide and up.

## Start or resume

1. Run `git status --short --branch` and inspect the relevant diff. Preserve changes already in the working tree.
2. For any feature or bug task, load the `whatsubb-workflow` skill in [`.claude/skills/`](.claude/skills) and follow its stages. Scope comes from the [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit): match the request to a code (C-xx or O-xx) before editing.
3. Write the test plan with `whatsubb-test-first` and get the user's approval before writing implementation code.
4. Verify current implementation in code and tests before treating a design as shipped. Use the Roadmap for delivery order and the Feature List for feature requirements. The archived phase documents provide historical context.

## Read by task

| Task | Read before changing code or requirements |
|---|---|
| Money, billing cycles, car costs | `whatsubb-money-rules` skill and the Feature List appendices |
| Manual CRUD, money, billing dates or legacy localStorage | [Phase 1 BRD](outputs/archive/subscription-hub-phase-1-brd.md) and [Architecture](outputs/archive/whatsubb-phase-1-architecture.md) |
| Accounts, import, database, forwarding, reminders or data deletion | [Phase 2 Specification](outputs/archive/whatsubb-phase-2-spec.md) and [Architecture](outputs/archive/whatsubb-phase-2-architecture.md) |
| Dashboard, receipt comparisons, review status, usage or simulation | [Phase 3 BRD](outputs/archive/whatsubb-phase-3-brd.md) and [Architecture](outputs/archive/whatsubb-phase-3-architecture.md) |
| Cross-device behavior | [Phase 2 Architecture](outputs/archive/whatsubb-phase-2-architecture.md) for account/API behavior. Do not add a mobile app framework. |
| Gmail, AI, external price sources or policy | [Phase 4 requirements and policy notes](outputs/archive/whatsubb-phase-4-notes.md) and [Architecture](outputs/archive/whatsubb-phase-4-architecture.md) |
| Cucumber, release checks, CI or incident recovery | [Quality and release plan](outputs/whatsubb-quality-testing-plan.md), the relevant requirement IDs, and [workflow](.github/workflows/quality.yml) |
| Thai project report, its diagrams or screenshots | [Report rules](docs/report/AGENTS.md) |
| Roadmap, BRD handoff or presentation | [WhatSubb Roadmap](outputs/whatsubb-roadmap.md) and [document index](outputs/whatsubb-phase-documents.md) |

## Verify and record

- Use the [README test commands](README.md) for the changed layer. Check shared money/date rules in Vitest, acceptance rules with executable Cucumber scenarios when warranted, browser flows in Playwright, and migrations or account constraints against real PostgreSQL in the integration suite.
- Count a Cucumber scenario as implemented when a `.feature` has matching step definitions and passes `npm run test:bdd`. Record proposed Gherkin in the [quality plan](outputs/whatsubb-quality-testing-plan.md) until its implementation is testable.
- Keep delivery status in the Roadmap and verification evidence in the quality checkpoint. Include the task ID, evidence or commands run, and remaining dependencies. Update the current requirement when the task changes its contract.
- Link tasks by ID in the project documents or GitHub. Commit or push when the user asks. Use synthetic data for tests, traces and demos.
