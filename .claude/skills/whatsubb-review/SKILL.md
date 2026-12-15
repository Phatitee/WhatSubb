---
name: whatsubb-review
description: Review a WhatSubb pull request or branch against the repo standards and the Feature List. Use before approving or merging any WhatSubb PR, or when asked to review WhatSubb changes. Wraps the general code-review skill with WhatSubb's spec and standards sources.
---

# WhatSubb review

Load `code-review` and run it with these inputs instead of its defaults.

- **Fixed point:** `develop` (three-dot diff `git diff develop...HEAD`).
- **Issue tracker:** GitHub Issues on this repo. Skip the `/setup-matt-pocock-skills` step.
- **Spec source, in order:** the linked Issue's acceptance criteria and its approved test plan comment; then the Feature List row for the C-xx/O-xx code; then `whatsubb-money-rules` for any formula.
- **Standards sources:** `AGENTS.md`, `README.md`, `whatsubb-money-rules`, and the test-layer table in `whatsubb-test-first`.

Add these WhatSubb checks to the Spec axis:

1. Every row of the approved test plan has a test, and the expected values match the plan literally.
2. No implementation file changed without a test that failed before it.
3. Money stays in integer minor units; THB and USD are never summed together.
4. No real personal data in tests, fixtures or screenshots.

Add `security-review` when the diff touches sign-in, sessions, account data, file upload or deletion.

Report findings; do not fix them in the same step. Merging stays with a human.
