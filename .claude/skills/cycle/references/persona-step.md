---
summary: Step 5 - target URL, deploy-topology gate, verdicts.
---

# Step 5 — Persona Test

Resolving the target and the preview gate are **read-only/idempotent**. A persona-test run (it writes to the app and the store) is
**side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

**First, the plan's outcomes, any scope**: someone other than the builder checks each (a persona test counts if it covers it).
Results go in Step 8 and the PR text; not checked → say so and why. `--no-persona` does not skip this.

Persona-test applies unless:
- the plan scope is `backend` only, or
- `--no-persona` was passed, the user's explicit override:
  still run Step 5.0, and under `[HALT]` say in Step 8 that `--no-persona`
  overrode the pre-merge gate. Any other way of not
  running persona-test is judged by Step 5.0
- Resolve the target URL in the same order `/persona-test` itself uses
  (Phase 0b): `--persona-url` flag → `PERSONA_TEST_APP_URL` env → (in
  `--autonomous` mode, where there's no human to ask) a running local dev
  server if one is detectable, else skip (→ `references/orchestration-rationale.md`
  §Step 5 — read when tempted to resolve from the env var alone). If no
  target resolves by any of these, **do not skip silently** — print
  `Step 5 skipped — persona-test has no target (PERSONA_TEST_APP_URL unset;
  pass --persona-url <url> to run it)` in the Step 8 summary. **Run Step 5.0 before accepting that skip**:
  under `[HALT]` the preview `--url` is the target, and a skipped run blocks ship.

### Step 5.0 — Deploy-topology gate (GREEN ≠ REALIZED #7)

Before driving the browser, resolve whether persona-test can actually GATE here —
**call the seam, don't re-decide in prose** (the decision is a tested function):

```bash
node scripts/cross-skill.mjs preview-gate --format human
```

Act on the directive:
- **`[HALT]`** (`previewGateMode: pre_merge_required`) — a preview env exists and is the pre-merge check.
  Run persona-test against the **preview `--url`** and **halt before merge/ship** until it passes;
  do not let Step 7 ship on a failed/again-skipped persona run.
- **`[WARN]`** (`post_merge_warning` — deploy-from-main / no preview) — surface the warning
  prominently: persona-test here is **POST-HOC and cannot prevent prod exposure**; its P0/P1
  findings are fast-follow, NOT a gate. Proceed, but say so in the Step 8 summary.
- **`[OK]`** (`not_applicable`, default) — silent; proceed normally.

Invoke `/persona-test <persona> <url>` — drives a browser as a registered
persona, collects P0–P3 findings.

**On verdict**:
- 0 P0 findings AND OVERALL is `Ready for users` → proceed to Step 6
- 0 P0 findings AND OVERALL is `Needs work` because of `authWallUntested`
  (persona-test hit a login wall with no auth bootstrap configured — the
  remedy is /persona-test's auth-bootstrap setup, not a /cycle step) → this is **not** a
  clean pass; it means the run never reached the app's primary
  authenticated surfaces. Surface this explicitly in the Step 8 summary
  (don't silently read "0 P0" as "proceed") and proceed only as a WARN,
  same posture as the `[WARN]` deploy-topology case above. **Not under
  `[HALT]`** (`pre_merge_required`): it is not a passing run there, so halt
  before ship until an authenticated run passes.
- ≥1 P0 finding → present to user, recommend fix before ship; offer to feed findings back into a new `/audit-code` round (under `[HALT]`, a P0 **blocks** ship until fixed)
