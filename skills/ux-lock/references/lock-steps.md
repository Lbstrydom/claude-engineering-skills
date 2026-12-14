---
summary: LOCK mode steps in detail - fix reading, harness, semantic handle ladder, RED proof, record, report.
---

# LOCK mode steps

Examples: `/ux-lock "modal closes before retry"`, `/ux-lock abc1234`, `/ux-lock "role=list on wine grid" --url https://myapp.railway.app`, `/ux-lock verify PLAN.md --url https://myapp.railway.app`.

## Selector examples

| Good (stable) | Bad (brittle) |
|---|---|
| `page.getByRole('button', { name: 'Add bottle' })` | `page.locator('#add-btn')` |
| `page.getByTestId('cellar-grid')` | `page.locator('.grid-abc')` |
| Element with `role="list"` exists | Element has class `wine-list-v3` |
| Modal closes when action button clicked | Internal state variable changes |
| Button is `aria-disabled` when form invalid | CSS opacity is 0.5 |
| Navigation to `/cellar` shows grid | `document.querySelector('.grid-abc')` |

### Step 0 — Understand the fix

1. If a commit hash is provided, read the commit message and diff
   (substitute the real hash for `$HASH`):
   ```bash
   git show $HASH --stat
   git show $HASH
   ```
2. Extract: what was broken, what was fixed, which files changed, which
   DOM elements are involved.
3. If a description is provided instead, ask clarifying questions only if
   the DOM contract is ambiguous.

### Step 1 — Check existing harness

```bash
ls tests/e2e/helpers/        # auth, axe helpers
cat playwright.config.*       # base URL, projects, timeouts
ls tests/e2e/*.spec.*         # existing specs for naming convention
```

If no Playwright setup exists, offer to bootstrap from the template.
See `references/scope-and-limitations.md` for the bootstrap commands.

### Step 1.5 — Ensure a semantic handle exists

If the fixed surface exposes no role/label/testid the ladder can target, the lock
task INCLUDES adding one to the app markup — the surface is already being touched
at fix time. The hook itself has a ladder (accuracy over convenience):

1. **Native semantic HTML / visible label** — when the element genuinely warrants
   it (clickable `div` → `button`; unlabelled input gains a `<label>`). A real
   accessibility improvement — verify with the spec's axe assertion.
2. **`data-testid`** — the default otherwise. Genuinely behaviour-neutral.
3. **`role` / `aria-label`** — ONLY when it accurately describes the element's
   function. Wrong ARIA is worse for screen-reader users than none; never add it
   purely to make a test targetable — that's what `data-testid` is for.

## Step 2.5


**A spec that has never failed is not a lock.** You have the fix and the spec in
hand right now; this is the only moment the proof is cheap.

1. Revert the fix in the working tree only; `git stash` is shared across worktrees, so avoid it: `references/scope-and-limitations.md` §Reverting the fix for the RED run.
2. Run the spec → **confirm RED**, and read the failure: it must fail *because
   the fixed behaviour is absent*, not because the page 404'd, the selector was
   wrong, or the app failed to boot.
3. Restore the fix → confirm GREEN.
4. Note the red output in the spec's header comment.

A spec can pass before the fix too, when its assertion cannot tell the guarded
outcome from an incidental one. → `references/history-and-evidence.md` §Step 2.5 —
read when a spec's RED/GREEN result is ambiguous.

**Watch for the spec that goes red for the wrong reason** — that is the same
failure wearing the opposite mask, and it is why step 2 says read the text.

→ `references/verification-discipline.md` §3.

## Step 3

After a compaction: Steps 0–2 are **read-only/idempotent** (re-run). Step 2.5 (reverts the fix) and Step 3 (writes spec rows) are **side-effecting**: never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

The spec is authored (Step 2). Execution and recording are now a single
deterministic call — the runner runs `npx playwright test`, parses the JSON
report from a file (never stdout), and writes BOTH the `regression_specs` and
`regression_spec_runs` rows itself. This replaces the old model-remembered
sequence (run → hand-parse → `record-regression-spec` → `record-regression-spec-run`)
that left the tables empty whenever a step was skipped or mis-parsed:

```bash
SPEC=tests/e2e/fix-name.spec.js   # the ONE file Step 2 wrote; assignment does not expand a glob
COMMIT=$(git rev-parse HEAD)
node scripts/ux-lock-run.mjs spec --spec "$SPEC" --commit "$COMMIT" --run-context manual --source-kind manual --strict-selectors
```

→ `references/history-and-evidence.md` §Step 3 — read when `regression_spec_runs`
looks empty or under-attributed in the store.

Pass `--strict-selectors` for newly generated specs (recommended — a spec you
just authored has no excuse for unmarked structural selectors; the flag fails
the run instead of warning). Omit it only when re-running legacy suites.

- **Auto-registers** the spec (upsert by `repo_id` + `spec_path`, supplying the
  required `source_kind` + a derived `description`) and records this run's
  pass/fail + duration. `--no-register` skips registration (records nothing).
- **Exit code reflects test pass/fail** — non-zero means the spec failed, so you
  (and `/ship-checked`/CI) see it. A *failing* run is still recorded as `passed:false`
  (not silently dropped).
- **Graceful**: cloud off → runs + prints, skips recording with a hint;
  Playwright missing → exit 5 (install hint); malformed report → hard error.
- No hand-parsing, no shell-quoting of free text (the runner owns the writes).

If the spec itself fails for environment reasons, debug: base URL via
`E2E_BASE_URL` (the runner sets it from `--url`); auth via `E2E_BEARER_TOKEN`;
timing via `await page.waitForSelector(...)`. `source_kind` selection +
multi-spec (`--specs`) details: `references/lock-mode-spec-generation.md`.

## Step 5 — Report

```
═══════════════════════════════════════
  REGRESSION SPEC — Created
  File: tests/e2e/<name>.spec.js
  Assertions: <n>
  Passes: ✓ chromium-desktop, ✓ chromium-mobile
  Recorded: spec-id <uuid> (source: <sourceKind>)
═══════════════════════════════════════
```

Omit the `Recorded:` line when cloud mode is off.

## When to use and integration

### Failure policy

Verify exits 0 even on fail — it's a report, not a blocker. The result is
readable via `cross-skill.mjs plan-satisfaction --plan-id <id>`
(`failing_p0_criteria`), but no step reads it to gate a ship today (see the
"Nothing gates on this today" rule above).

---

## When to use this skill

- **After /audit-code convergence**: lock in the fixes before moving on
- **After a /persona-test P0 fix**: prevent recurrence
- **After any production bug fix**: before closing the issue
- **Before a major refactor**: baseline the current behaviour
- **After /plan implementation**: `verify` mode grades the implementation

---

## Integration with other skills

- **/audit-code** converges → **/ux-lock** locks in fixes
- **/persona-test** finds P0 → fix → **/ux-lock** prevents recurrence
- **/ship-checked** warns if recent fixes lack regression specs
- **/plan** produces Acceptance Criteria → **/ux-lock verify** grades implementation

---

## Scope + limitations

Works for web apps served via URL. Limited for Obsidian/Electron apps,
CLI tools, and anti-bot-protected URLs. Full guidance:
`references/scope-and-limitations.md`.
