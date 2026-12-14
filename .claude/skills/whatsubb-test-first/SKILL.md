---
name: whatsubb-test-first
description: Write the WhatSubb test plan before any implementation. Use at the start of every WhatSubb feature or bug task, after the acceptance criteria are known and before planning or writing application code. Produces the agreed list of behaviours, seams and example values that the red-green loop then implements one at a time.
---

# Test first, before the task starts

The test plan is written and approved before any application code exists. It decides *what* will be tested. Writing the tests themselves still happens one at a time in the `tdd` loop, so the plan never becomes a pile of untested-against-reality test code.

## 1. Pick the seams

Use only these layers. Each behaviour goes to the lowest layer that can observe it.

| Layer | Tool | Location | Use for |
|---|---|---|---|
| Rules | Vitest | `tests/unit/` | Money, dates, billing cycles, car costs: pure functions in `lib/` |
| Acceptance | Cucumber | `tests/bdd/*.feature` + `*.steps.ts` | The Feature List criterion in user words |
| Browser | Playwright | `tests/e2e/` | Forms, navigation, 320 px layout, keyboard |
| Database | Vitest integration | `apps/api/test/integration/` | Migrations, constraints, account isolation |

Do not mock code in this repo. Mock only time (fix "today"), email providers and the LLM.

## 2. Write the plan

Post this as a comment on the Issue:

```markdown
## Test plan for [C-xx]

| # | Behaviour (one sentence, user words) | Layer | Example input | Expected (literal) | Source |
|---|---|---|---|---|---|
| 1 | Yearly 1,200 THB averages 100 THB per month | Rules | 120000 satang, yearly | 10000 satang | Feature List appendix A |
| 2 | ... | | | | |

Out of scope: <behaviours deliberately not tested and why>
```

Rules for the plan:

- Expected values are literals from the Feature List, its appendices, or a worked example. Never compute them the way the code will.
- Cover the edge cases that apply: month-end (31st into a 30-day month), leap year (29 Feb), today equals due date, last instalment, zero or missing date, THB and USD kept apart.
- One acceptance scenario per Feature List criterion; edge cases live in the Rules layer.
- Keep it short: 5–15 rows for a normal task.

## 3. Gate

Stop and ask the user to approve the plan. Do not create a branch, plan, or write code until they approve or edit it. Record the approved version in the Issue.

## 4. Hand off

After approval, load `tdd` and work the plan top to bottom, one row per red → green cycle. Before each green, run the single test and confirm it fails for the expected reason (assertion mismatch, not an import or typo error). If a row turns out wrong while building, update the Issue comment and tell the user; do not silently change an approved expected value.
