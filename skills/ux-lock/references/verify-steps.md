---
summary: VERIFY mode Steps V0-V5 - parse, resolve URL, generate the spec, run and record, accounting and graceful modes.
---

# VERIFY mode steps

After a compaction: Steps V0–V2 are **read-only/idempotent** (re-run). Steps V3–V5 write rows and are **side-effecting**: never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

### Step V0 — Parse the plan

Read the plan at the path in `$ARGUMENTS` (first positional after

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->
_This site: `subcommand` — verify requires a plan path; ask for it and stop rather than grading the app against a guessed plan._

`verify`). Parse the Acceptance Criteria section using `scripts/lib/plan-criteria-parser.mjs`.

If `found = false` → plan has no Acceptance Criteria; offer to add one.
If `errors.length > 0` → print + stop (malformed criteria).

Register the plan → capture `planId`.

### Step V1 — Resolve base URL

Priority: `--url` flag → `E2E_BASE_URL` → `PERSONA_TEST_APP_URL` → ask.

### Step V2 — Generate one spec, N tests

Create `tests/e2e/verify-<plan-slug>.spec.js` with one `test()` per
criterion, using the translation-rules table.

Full template + translation rules + persistence protocol:
`references/verify-mode-generation.md`.

### Step V3–V5 — Run + record (deterministic — ONE call)

After authoring the verify spec (one `test()` per criterion, each carrying its
`criterion_hash` as an annotation — see the reference), run + record in one
deterministic call. The runner runs the spec, maps each test result back to its
criterion via the `criterion_hash` annotation, and writes the
`plan_verification_runs` + `plan_verification_items` rows itself — replacing the
old model-remembered run → parse → `record-plan-verify-run` →
`record-plan-verify-items` sequence:

```bash
COMMIT=$(git rev-parse HEAD)
PLAN_FILE=my-plan.md                      # the plan passed to verify
SPEC_FILE=tests/e2e/verify-slug.spec.js   # the spec Step V2 generated
node scripts/ux-lock-run.mjs verify --plan "$PLAN_FILE" --spec "$SPEC_FILE" --plan-id PLAN_UUID --commit "$COMMIT" --url BASE_URL --strict-selectors
```

(`--strict-selectors`: verify specs are newly generated, so the selector-policy
lint fails rather than warns on an unmarked structural selector. Note V3
registers the SPEC row via cross-skill; this call owns only the RUN rows.)

- **Every criterion is accounted for** (plan §2.3): a criterion with no matching
  test → `passed:false` ("no matching test result"); multiple results for one
  hash → fail if ANY failed; a test with no expected criterion (orphan) is
  logged + counted but NOT inserted (the items table is strictly
  per-expected-criterion).
- The `criterion_hash` is recomputed from the plan by the runner (via
  `plan-criteria-parser.mjs`), so it matches the authored spec's annotation
  exactly. Pass `--plan-id` (the `plans` row UUID) or the run is not recorded.
- **Graceful**: cloud off → runs + prints, skips recording; Playwright missing →
  exit 5. **Verify is a report, not a blocker** — it exits 0 even when criteria
  fail; a non-zero exit means the spec could not RUN (PW missing / fatal), not
  that a criterion failed. Exit 4 (`error.code: PERSIST_FAILED`) means it RAN
  but its run or criterion rows were NOT recorded.
- **Nothing gates on this today** — `/ship-checked` never queries `plan_satisfaction`
  as a gate; do not tell the user a failing verify blocks shipping.
  → `references/history-and-evidence.md` §Steps V3–V5 — read when asked whether
  verify gates `/ship-checked`, or before claiming it does.

Write the verify-spec template so each test carries
`{ annotation: [{ type: 'criterion_hash', description: '<hash>' }] }` — naming
the test by prose is not enough (the hash can't be recovered from a title).
Full template + translation rules: `references/verify-mode-generation.md`.
