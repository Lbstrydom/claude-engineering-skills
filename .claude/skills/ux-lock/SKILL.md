---
name: ux-lock
description: |
  Generate Playwright e2e specs. Two modes:
    1. LOCK mode — pin a fix's DOM contract so it doesn't regress (default).
    2. VERIFY mode — check that a /plan plan was actually implemented
       by parsing its Acceptance Criteria section and driving the live URL.
  VERIFY mode grades a plan against a RUNNING app. To judge the plan document
  itself, before anything is built, that is /audit-plan.
  Triggers on: "ux lock", "lock ux", "lock in the fix", "write regression spec",
  "generate e2e test for", "regression test for commit", "lock this fix",
  "verify the plan", "verify plan implementation", "check the plan was built",
  "audit frontend implementation", "did we ship the plan".
  Full command syntax: see the Usage section in this skill.
---

# UX Lock — Playwright Spec Generator & Plan Verifier

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/ux-lock/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your
> context, re-read it.

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
  /ux-lock <commit-or-description> [--url <base-url>]     — lock mode (default): pin a fix's DOM contract
  /ux-lock verify <plan.md> [--url <base-url>]            — verify mode: one test per Acceptance Criterion, graded against the live URL
```

Read the first word of `$ARGUMENTS`:

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator-supplied input first, else
the host's verbatim invocation suffix, else the span of the user's **current**
message naming this skill or its subject. Never inferred from surrounding
conversation. This site is `subcommand`; on empty input, ask whether to LOCK a fix or VERIFY a plan and stop — the two modes read different inputs and write different artifacts.
Full contract: `references/input-acquisition.md`.


- `verify` → **Mode: VERIFY**
- otherwise → **Mode: LOCK**

---

## DOM-contract rule (both modes) — covers LOCATION and assertion

The spec must **locate and assert** on public DOM contracts, not implementation
details. Avoiding `toHaveClass()` while locating via `page.locator('#id')` still
ships all the brittleness — the rule constrains both halves:

**Selector priority ladder (location)** — take the FIRST rung that works:

1. `page.getByRole(role, { name })` — first choice
2. `page.getByLabel(...)` / `page.getByPlaceholder(...)` — form controls
3. `page.getByText(...)` — static user-visible copy
4. `page.getByTestId(...)` — when no accessible handle exists
5. CSS `#id` / `.class` — **last resort only**, and it must carry a justification
   marker on the same line or the line above:
   `// selector-policy: structural — <why no semantic handle is possible>`
   (the reason is mandatory; the run pipeline lints unmarked structural selectors
   — warn by default, `--strict-selectors` fails the run)

**Rules**:
- Locate via the ladder above; assert on semantic HTML (`role`, `aria-*`,
  `data-testid`) — never CSS classes
- Assert on user-visible behaviour (click → result) — never internal state
- Assert on accessibility (axe-core) when the fix touched a11y
- Never import the app's own modules into the spec process — drive the UI
  (see `references/scope-and-limitations.md`)

---

## Mode: LOCK

### Steps 0–1.5 — Understand, check the harness, add a handle

**Before Step 0, read `references/lock-steps.md`** — read the fix, check the Playwright harness (offer to bootstrap), and give an untargetable surface a semantic handle (native HTML or a label, then `data-testid`; `role`/`aria-label` only when accurate, never just to target).

### Step 2 — Generate the spec

Use the template + fix-type assertion map in
`references/lock-mode-spec-generation.md`. One file per fix, named
`tests/e2e/<ticket-or-round>-<description>.spec.js`.

### Step 2.5 — Prove the spec RED before you record it (mandatory)

**A spec that has never failed is not a lock.** Revert the fix in the working tree only (**no `git stash`** — it is shared across worktrees) → run → **confirm RED and read the failure** (because the fixed behaviour is absent, not a 404, a wrong selector or a failed boot) → restore → confirm GREEN → note the red output in the spec header. Detail: `references/lock-steps.md` §Step 2.5.

### Step 3 — Run + record (deterministic — ONE call)

Run and record in **one call** — the runner runs Playwright, parses the JSON report and writes both rows:

```bash
SPEC=tests/e2e/fix-name.spec.js   # the ONE file Step 2 wrote; assignment does not expand a glob
COMMIT=$(git rev-parse HEAD)
node scripts/ux-lock-run.mjs spec --spec "$SPEC" --commit "$COMMIT" --run-context manual --source-kind manual --strict-selectors
```

A non-zero exit means the spec failed (a failing run is still recorded as `passed:false`). Flags, graceful modes and environment debugging: `references/lock-steps.md` §Step 3.

### Step 5 — Report

Report the spec file, assertion count, projects passed and the recorded spec id (omit when cloud is off); card in `references/lock-steps.md` §Step 5.

---

## Mode: VERIFY

Grade a `/plan` plan against its live implementation. Each
criterion in the Acceptance Criteria section becomes one Playwright `test()`;
per-criterion outcomes are recorded with a stable `criterion_hash` for
time-series tracking across verify runs.

### Steps V0–V5 — Parse, generate, run, record

**Before V0, read `references/verify-steps.md`** (and `references/verify-mode-generation.md` when writing the spec). The plan path is the first positional after `verify` (ask and stop rather than guessing). No Acceptance Criteria → offer to add one; parser errors → print and **stop**. Then one command:

```bash
COMMIT=$(git rev-parse HEAD)
PLAN_FILE=my-plan.md                      # the plan passed to verify
SPEC_FILE=tests/e2e/verify-slug.spec.js   # the spec Step V2 generated
node scripts/ux-lock-run.mjs verify --plan "$PLAN_FILE" --spec "$SPEC_FILE" --plan-id PLAN_UUID --commit "$COMMIT" --url BASE_URL --strict-selectors
```

**Verify is a report, not a blocker** — it exits 0 even when criteria fail; non-zero means the spec could not RUN. Exit 4 (`error.code: PERSIST_FAILED`) means it RAN but its run or criterion rows were NOT recorded. **Nothing gates on this today** — do not tell the user a failing verify blocks shipping.

### Step V6 — Report

Emit pass/fail/**skipped** counts per severity, the `verdicts` (fixed / still_broken /
inconclusive: `still_broken` alone is a proven failure; say so beside the status) and the failing P0 criteria.
**A skipped P0/P1 is neither a pass nor a failure and must be rendered as its own
line — never silently dropped**: `/ship-checked` excludes it, so only this report shows it. Status rubric is a full precedence table, not three
independent conditions: `PLAN_NOT_SHIPPED` (any P0 failed) →
`PLAN_PARTIAL` (any P0/P1 skipped, or any P1 failed) → `PLAN_SATISFIED` (all
P0+P1 evaluated and passing). Full template + precedence table:
`references/verify-mode-generation.md`.

## Scope and limitations

Web apps served via URL; limited for Obsidian/Electron, CLIs and anti-bot URLs (`references/scope-and-limitations.md`). Use after `/audit-code` convergence, a persona-test P0 fix or a production bug fix.

---

## Reference files

This skill's canonical flow is above. The files below cover specialised
situations — read them only when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/lock-steps.md` | LOCK mode steps in detail - fix reading, harness, semantic handle ladder, RED proof, record, report. | LOCK Step 0 (mandatory). |
| `references/verify-steps.md` | VERIFY mode Steps V0-V5 - parse, resolve URL, generate the spec, run and record, accounting and graceful modes. | VERIFY Step V0 (mandatory). |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Unsubstituted or empty input. |
| `references/lock-mode-spec-generation.md` | LOCK mode — full Playwright spec template + fix-type assertion map + persistence recipe. | LOCK Step 2. |
| `references/verify-mode-generation.md` | VERIFY mode — criterion parser wiring, translation rules, per-criterion run+record protocol. | VERIFY Steps V2 and V6. |
| `references/scope-and-limitations.md` | Where /ux-lock works well, where it doesn't (Obsidian/Electron), and fallback strategies. | Obsidian/Electron/CLI target, harness bootstrap, or Windows MCP trouble. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Step 2.5, and Step V6 (§7 skipped criteria). |
| `references/history-and-evidence.md` | The measured cases behind Step 2.5's RED proof, the Step 3 store diagnosis, and why nothing gates on verify today. | Ambiguous RED/GREEN, empty spec-run rows, or a gating question. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` in a worktree and no hydrate bootstrap. |

— end of /ux-lock —
