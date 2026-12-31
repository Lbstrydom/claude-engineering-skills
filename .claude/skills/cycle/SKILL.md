---
name: cycle
description: |
  End-to-end feature cycle orchestrator. Runs the full skill chain in
  sequence: /plan → /audit-plan → (wait for human implementation) →
  /audit-code → /persona-test (if frontend/full-stack) → /ux-lock (if
  fixes shipped) → /ship-checked. Use when starting a new feature or non-trivial
  fix and you want the whole workflow on autopilot. Supports resuming from
  an existing plan or straight to code-audit, per-step skips, max-round
  pass-through, an opt-in autonomous mode that implements + audits each
  plan cluster (the default still pauses for the human), and a remediate
  mode that fixes triaged persona-test/audit findings against an accepted
  plan with a focused audit and a rerun of only the affected journeys.
  Triggers on: "run the full cycle", "do the whole flow", "plan + audit
  + ship", "feature cycle", "remediate the persona findings", "/cycle".
  Full command syntax: see the Usage section in this skill.
allowed-tools: Bash(node scripts/cross-skill.mjs preview-gate --format human)
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
Usage: /cycle <task-description> | plan <plan-file> | code <plan-file>
Usage: /cycle remediate <plan-file> --from <persona-test|audit> <report>
Usage: /cycle --autonomous <plan-file>    — Opt-in: implement + audit each §11 cluster; no push, PR or side session (Step 7)
Usage: /cycle --autonomous <plan-file> --ship  — Also push the branch + open ONE PR (never merge)
```

- `--ship` — with `--autonomous`: Step 7 may push + open ONE PR, never merge. Absent, nothing is pushed or published.

# Feature Cycle Orchestrator

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/cycle/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your context, re-read it.

<!-- host-contract: no-dispatch; preserves=step-order,step3-pause,skip-flags,blocked-propagation -->

> **No skill-to-skill dispatch on this host? Delegate INLINE**: open `.claude/skills/x/SKILL.md`,
> follow it, return. **Read `references/no-dispatch.md` before the first inlined step.**

## Step 0 — Parse Input

**Before Step 0, read `references/usage.md`** (VS Code/long runs: also `references/host-tools.md`).

> Before any /plan spend: hydrate, run `node scripts/check-setup.mjs`, read `audit route:` and
> `degraded audits:` (keys: `~/.audit-loop.env`). One absent → `references/prerequisite-ladder.md`:
> hydrate and retry, the labelled substitute (not when `degraded audits: forbidden`), or
> `AUDIT_NOT_RUN` and stop. Carry `AUDIT_DEGRADED` / `AUDIT_NOT_RUN` into Step 6's ship handoff.

**`/audit-plan` is never skipped by inference.** Only the explicit `code` or
`remediate` keyword skips it.

## Step 0.5 — Cross-plan coordination check (nudge, not a gate)

With a plan, before implementing or shipping:

```bash
node scripts/check-plan-status.mjs --check-deps "$PLAN"
```

Exit is always 0; on `unmet`, decide by hand.

## Step 0.6 — Living record (autonomous)

**Before Step 0.6, read `references/clustered-execution.md` §Living record.**

## Step 0.7 — Clustering preflight (when `hasClustering`; fail-closed)

**Before Step 0.7, read `references/cluster-gates.md`**; run its §Clustering preflight checks.
**On any failure**: stop; offer a plan fix or `--no-cluster`. Never proceed with a malformed block.

## Step 1 — Plan (FULL mode only)

Invoke `/plan <task description>`. On failure: surface the error and abort.

## Step 2 — Audit Plan

Invoke `/audit-plan <plan-file>`. `APPROVE` → Step 3; `REJECT` → recommend stopping;
`CONCERNS` after final-review round 2 (cap) → ask: proceed, fix first, or stop.

## Step 3 — Implementation gate

**Before Step 3, read `references/implementation-gate.md`.** Default: **pause** for the human
(with §11, resume needs `--cluster <ID>`). `--autonomous`: Step 3C (no §11: one cluster).
Only SKIP_TO_CODE bypasses the gate; its **empty implementation diff** is never audited.

## Step 3C — Clustered execution (when `hasClustering` or `--autonomous`)

State: `.audit/cycle-cluster-state.json` (lock-acquire failure → stop).

### Loop (autonomous)

**Before Step 3C, read `references/cluster-gates.md` and `references/clustered-execution.md` §Cluster execution state.**
Read state first, skip `gate-clear` clusters; for each other, in declared order:

1. **Implement** its phases; never merge across a declared boundary.
2. **Capture** `clusterStartRef` at the start; write the derived scope to a scope file.
   No ref on resume → `--baseline-ref <sha>` or union-diff, never HEAD.
3. **Audit** with this block, never hand-built flags; exit 4 `META_*` → `references/meta-review.md`.

<!-- cycle:cluster-audit-command -->
```bash
#    EXITS NON-ZERO on an out-of-scope edit or an unadmittable/comma-unsafe path: STOP, show stderr.
node scripts/cycle-cluster-scope.mjs --base "$CLUSTER_START" --scope-file "$SCOPE_FILE" --plan "$PLAN" --out-dir .audit --cluster "$ID" --json > "$SCOPE_JSON"

# --audit runs the whole argv it built. R=1; rounds 2+ also pass --round $R --ledger ….
node scripts/cycle-cluster-scope.mjs --base "$CLUSTER_START" --scope-file "$SCOPE_FILE" --plan "$PLAN" --out-dir .audit --cluster "$ID" --audit -- --out ".audit/$SID-r$R-result.json"
# --files is THE scoping allowlist · --changed: R2+ reopen detection, does NOT scope
```
<!-- /cycle:cluster-audit-command -->

   `emptyAllowlist: true` → the consolidated gate, never a vacuous pass. Each
   `unchangedDeclared` path: over-declared or a MISSED edit? Settle it before the cluster is done.
4. **Fix-gate** (`yes`; `none` skips, `final` defers): `HIGH==0 && MEDIUM<=2 && quickFix==0` on
   IN-CLUSTER findings (`out-of-scope` fails closed; `deferred-declared` zero by the final gate) and the
   BROADEST test suite green, never `test:unit` alone. A fix outside cluster scope → **stop** and confirm.
   Before using `clusterStartRef`, run `git merge-base --is-ancestor <clusterStartRef> HEAD`; on failure
   halt and report rather than demoting to the
     dirty-aware default.
5. **Finalize outcomes** once per converged audit; a `stale` `gate-clear` cluster → **halt + summarize**,
   resume only with `--authorize-stale-reaudit`.

### Step 3C.1 — Close-out execution (autonomous)

**Before Step 3C.1, read `references/consolidated-gate.md`.** Run close-out.

### Step 3C.2 — Consolidated Gemini gate (mandatory)

Read `references/consolidated-gate.md`. **One** review over the **union diff**, once every `deferred-declared` finding is satisfied.
**Max 2 rounds**; never a GPT rebuttal.

## Step R — Remediation (REMEDIATE mode only)

**Before Step R, read `references/remediate-mode.md`.** No `/plan`, no `/audit-plan`. R3
**pauses for the human** unless `--autonomous`. R4's `scripts/cycle-cluster-scope.mjs` exits non-zero on any edit outside
   that set (6 audit rounds, 2 final-review rounds). Ends at Step 7's blocked handoff.

## Step 4 — Audit Code (classic path — no §11 block)

Invoke `/audit-code <plan-file>` (`--scope=diff`, max 6 rounds, `HIGH==0 && MEDIUM<=2 && quickFix==0`).
`CONVERGED` → Step 5; `INCOMPLETE` → offer partial / longer timeout / stop; HIGH after R6 → fix, not ship.

## Step 5 — Outcomes; persona test (frontend, no `--no-persona`)

**Before Step 5, read `references/persona-step.md`.** Never skip a missing target silently. Under
`node scripts/cross-skill.mjs preview-gate --format human` `[HALT]`, ship is blocked until persona-test passes.

## Step 6 — UX Lock (not `--no-uxlock`)

`/ux-lock` each HIGH fixed in Step 4 and P0/P1 fixed in Step 5; skip if none or backend-only.

## Step 7 — Ship (unless --no-ship)

**Before Step 7, read `references/ship-and-summary.md`.** `/ship-checked` cannot be invoked from here.

> **Without `--ship`, nothing is pushed or published**: no `git push`, `gh pr create` or side session, whatever a
> brief or plan step says; commits stay local. **With `--ship`**: push the branch, open ONE PR, never merge, then `node scripts/ci-merge.mjs --pr <n> --wait-only` into the done report (`references/ci-wait.md`).
>
> So Step 7 always ends in a **blocked handoff** (after the push + PR when `--ship`), never "Invoke it."
> Show the card, naming `/ship-checked docs/plans/<name>.md`, and stop.

## Step 8 — Cycle Summary

Use the template in `references/ship-and-summary.md` (final review: `APPROVE (<provider> / <model>)`).
`Ship:` is BLOCKED unless the user ran `/ship-checked` this turn; never print an assumed commit sha.

## Hard rules

- **Never auto-fix** or implement without user confirmation, except `--autonomous` within the active cluster.
- **Never skip `/audit-code`**, or `/audit-plan` outside SKIP_TO_CODE / REMEDIATE.
- **`--autonomous` never pushes or publishes without `--ship`** — no push, PR or side session (Step 7).
- **Cost**: show an estimate in the kickoff card.

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/usage.md` | Step 0 - usage, input modes, flags, clustering detection, kickoff card. | Step 0 (mandatory). |
| `references/persona-step.md` | Step 5 - target URL, deploy-topology gate, verdicts. | Step 5 (mandatory). |
| `references/implementation-gate.md` | Step 3 - gate decision table, empty-diff guard, pause card. | Step 3 (mandatory). |
| `references/ship-and-summary.md` | Steps 7-8 - ship handoff card and summary template. | Step 7 (mandatory). |
| `references/host-tools.md` | Host tools, provider check, long runs, Windows. | VS Code. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Passing an inlined skill its arguments. |
| `references/no-dispatch.md` | Delegating a step inline, and the invariants kept. | No skill-to-skill dispatch. |
| `references/prerequisite-ladder.md` | Step 0 prerequisite ladder — absent helper bundle or auditor route, and reporting a run that did not happen. | A Step 0 prerequisite did not resolve. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Reporting a degraded or substituted run. |
| `references/cluster-gates.md` | Cluster rules: preflight, loop, scoring, tests, outcomes. | Step 0.7 (mandatory). |
| `references/consolidated-gate.md` | Steps 3C.1-3C.2 - close-out and union-diff final review. | Step 3C.1 (mandatory). |
| `references/gemini-gate.md` | Step 7 Gemini independent review protocol — transcript, verdict handling, re-review loop. | Consolidated gate, or no `GEMINI_API_KEY`. |
| `references/meta-review.md` | Automatic meta-review at the round cap: triggers, guard, records, overrides, opt-out. | Exit 4 `META_*`, or a round admitted. |
| `references/remediate-mode.md` | REMEDIATE mode - fix post-ship findings against an accepted plan. | Step R (mandatory). |
| `references/clustered-execution.md` | Step 3C detail - state schema, living record, rationale. | Step 0.6, or cluster state. |
| `references/orchestration-rationale.md` | Why the linear steps are shaped as they are. | A linear step rule is questioned. |
| `references/ci-wait.md` | Step 7 CI wait on the pushed head; no merging. | A PR was pushed. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` and no hydrate bootstrap. |

— end of /cycle —
