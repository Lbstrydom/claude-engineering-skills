---
summary: Phase 0 and Steps 0.5a-0.5b.
---

# Pre-ship gates: Phase 0 and Steps 0.5a-0.5b

Read before Phase 0. Steps 0.5e-0.5j and 0.5f, 0.5c, 0.5d are in `pre-ship-nudges.md`.

## Phase 0 — Repo Stack Detection

**Effect: read-only/idempotent** — re-run after a compaction.

Run the `detect-stack` command in SKILL.md Phase 0.

Returns `{ stack, pythonFramework, environmentManager, detectedFrom }`.

| `stack` | Behaviour |
|---|---|
| `js-ts` | Pre-push: `npm test`, linter + type-check + format if configured |
| `python` | Pre-push: see `python-environment-discovery.md` — env wrapper + tool probe |
| `mixed` | Run BOTH stacks' checks — required-tool absence in either blocks |
| `unknown` | Skip stack-specific checks; proceed with universal git workflow |

**Source repo, before the full push check:** `npm run guards:preflight` (about 1-2 min) runs the whole-suite guard tests and static checks that a targeted test run cannot reach, as the real checks and not copies. It is an early look, and the pre-push run still covers everything; a result marked INCOMPLETE is not a pass. Rationale: the source repo's test-cost runbook, section 0.

Python framework (if detected) shapes status.md section titles — see
`status-md-format.md`.

## Step 0.5 — Pre-Ship Gate Queries (non-blocking by default)

**Effect: read-only/idempotent** — re-run after a compaction.

Collect signals before proceeding so the ship_event emitted at the end
is accurate. Best-effort — if a query fails, log and proceed. Sub-step order:
`0.5a → 0.5b → 0.5e → 0.5g → 0.5j → 0.5h → 0.5i → 0.5f`, then the H2 Steps 0.5c and 0.5d.
Incident history behind every rule below: `pre-ship-gate-queries.md`
— read when debugging a nudge's behaviour, or before changing one.

### 0.5a — Recent persona-test P0s for this repo

**Effect: read-only/idempotent** — re-run after a compaction.

Run bare — the command resolves the repo itself (`--repo` -> `PERSONA_TEST_REPO_NAME` -> ambient `git remote`).
**Never pass `--repo "$PERSONA_TEST_REPO_NAME"` as a shell expansion** — see
`pre-ship-gate-queries.md` §0.5a for why.

```bash
node scripts/cross-skill.mjs persona-outcomes summary
```

Returns `{ok, cloud, measured, scope:{mode,repoId,slug}, sessionId,
sessionCreatedAt, persona, verdict, rawP0, rawP1, labeled: {closed,
open_relabeled_fixed, open_relabeled_stale, unlabeled, pending_verification},
openP0, openP1, pendingVerificationP0, pendingVerificationP1}`.

**Check `measured` BEFORE reading any count** (same rule as Step 0.5b).
`measured: false` means the gate asked nothing — report it as UNMEASURED,
naming the resolution it attempted, and never as "gate silent".

**Closed failure semantics — never a NEW blocker**:
- `cloud: false` → proceed without the UX gate, exactly as today.
- `measured: false` → print the UNMEASURED card, then proceed.
- `sessionId: null` **with `measured: true`** → the gate is genuinely silent —
  name the repo it resolved (`scope.slug`, `scope.mode`).
- `ok: false` (a real store/query failure) → log one warning line and fall
  back to the legacy raw read.
- `pendingVerificationP0 > 0` → neither open nor clear: say so and proceed.

The UNMEASURED card, the legacy read command and the pending line:
`step-0-5-edge-cases.md` §0.5a — read it for any of the last
four cases except a genuinely silent gate.

Capture `openP0` + `openP1` (or the legacy fallback's `p0_count`/`p1_count`)
as `open_p0_count`/`open_p1_count` for the ship_event record. If `openP0 > 0`
(or the legacy fallback's `p0_count > 0`):

```
⚠ UX GATE (non-blocking)
  Last persona test: "<persona>" — <N> days ago → <verdict> (P0: <n>, P1: <n>)
  Unresolved P0s detected. These are user-visible broken flows.
  Shipping anyway — consider fixing before next user-facing release.
  Label fixed/dismissed P0s: node scripts/cross-skill.mjs persona-outcomes --worksheet
```

The worksheet line only appears when the PRIMARY read succeeded (the legacy
fallback path has no outcome ledger to label against).

### 0.5b — Fixes that lack a /ux-lock regression spec

**Effect: read-only/idempotent** — re-run after a compaction.

```bash
node scripts/cross-skill.mjs list-unlocked-fixes
```

Returns `{ok, cloud, scope:{mode,repoId,slug}, measured, reason, rows, shown, total,
byMode:{total,code,plan}, allAges, agedOut, agedOutByMode:{code,plan}, prePractice,
practiceStart}`.

**Check `measured` BEFORE reading any count.** `measured:false` means *nothing
was measured* (`reason: repo-identity-unresolvable` / `cloud-off`) — the zeroes
are "not applicable", **not** "no obligations". Report it as unmeasured; never
render it as a clean backlog.

**Watch `agedOut` — it should be 0**: non-zero means obligations expired from the
14-day window (a real leak). `--all-ages` reads past the window
(`step-0-5-edge-cases.md` §0.5b).

**Never hand-derive a repo id** — pass no flag (ambient identity) or
`--repo <owner/repo>`; `--repo-id` is verified against `audit_repos`, and an
unresolvable one reports `measured:false` rather than an authoritative empty
backlog.

**Use `byMode.code` as `missing_spec_count` — NOT `rows.length`.** `rows` is
capped at 20, and `byMode.plan` rows are section references for which **no lock
of any kind can ever exist**.

**`danglingLocks` — a recorded lock whose test file is no longer there.**
`count: null` means the question went unasked — distinct from `0`. When
`count > 0`, act on each sampled row
(`step-0-5-edge-cases.md` §0.5b).

Judge each row by `primary_file` before suggesting a fix (`/ux-lock` covers only
DOM-facing fixes), if `byMode.code > 0`:

```
⚠ REGRESSION LOCK GATE (non-blocking)
  <byMode.code> code fix(es) have no locked regression coverage
  (+ <byMode.plan> plan finding(s), which cannot be locked — not an obligation):
    • <primary_file>: <one-line detail>
  These will silently regress under future refactors.
  Backend/CLI/library fix → a unit or integration test IS the lock. Record it:
    node scripts/cross-skill.mjs lock-with-test --worksheet
  (reviewed queue; read the test before locking — a same-named file is not
  proof of coverage, and the writer refuses a missing path or empty rationale).
  UI/DOM-facing fix → /ux-lock; on React surfaces prefer a unit test unless
  the contract genuinely needs a live DOM.
```

(The React caveat's history → `flow-rationale.md` §0.5b — read when
deciding whether /ux-lock fits a React surface.)

If `agedOutByMode.code > 0`, print the lost-obligations card as well
(`step-0-5-edge-cases.md` §0.5b); do **not** print `prePractice` as a
backlog. To re-run locked specs before the push (optional gate), use that
section too; a non-zero exit there is a `test-failure` block reason.
