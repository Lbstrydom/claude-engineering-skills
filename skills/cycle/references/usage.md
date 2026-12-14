---
summary: Step 0 - usage, input modes, flags, clustering detection, kickoff card.
---

# Step 0 — Parse input

Step 0 is **read-only/idempotent**: re-run it after a compaction.

Chains the existing atomic skills into one workflow so you don't have to
remember which to invoke when. Each step is a delegation to the
underlying skill — this orchestrator just sequences + waits.

**This skill does NOT duplicate logic from the atomic skills**. If you
want fine control over a single step, invoke that step's skill directly
(`/audit-code`, `/audit-plan`, etc.). Use `/cycle` when you want the
golden-path workflow without thinking about it.

## Full usage

```
Usage: /cycle <task-description>          — Full chain from scratch
Usage: /cycle plan <plan-file>            — Skip /plan only; still audits the plan, then the implementation gate
Usage: /cycle code <plan-file>            — Skip to code-audit-then-ship (plan accepted, code written)
Usage: /cycle remediate <plan-file> --from persona-test <report.md> [--persona-url <url>]  — Fix triaged P0/P1s against an accepted plan; focused audit; rerun affected journeys only
Usage: /cycle remediate <plan-file> --from audit <result.json>   — Same, sourcing HIGH findings from an audit result
Usage: /cycle <plan-file> --no-persona    — Skip persona-test step
Usage: /cycle <plan-file> --persona-url <url> — Explicit persona-test target (local dev server, no PERSONA_TEST_APP_URL needed)
Usage: /cycle <plan-file> --no-uxlock     — Skip ux-lock step (no UI changes)
Usage: /cycle <plan-file> --no-ship       — Stop after audit; don't commit or push
Usage: /cycle <plan-file> --max-rounds N  — Pass through to /audit-plan and /audit-code
Usage: /cycle --autonomous <plan-file>    — Opt-in: implement + audit each §11 cluster; stops before ship: no push, PR or side session (Step 7)
Usage: /cycle --autonomous <plan-file> --ship  — Also push the branch + open ONE PR (never merge)
Usage: /cycle code <plan-file> --cluster <ID> [--baseline-ref <sha>]  — Resume one declared cluster (human clustered path)
Usage: /cycle --autonomous <plan-file> --authorize-stale-reaudit      — Resume a halted autonomous run; re-process stale clusters
```

## Step 0 prerequisite

> **A prerequisite that does not resolve is a stop, not a mid-flow death.**
> /cycle pays for /plan before any audit, so resolve the audit prerequisites
> HERE: hydrate the helper scripts, then run `node scripts/check-setup.mjs` and
> read `audit route:` and `degraded audits:`. A fresh worktree has no keys — the
> route comes from `~/.audit-loop.env`. If one is absent,
> `prerequisite-ladder.md` decides: hydrate and retry, the labelled
> substitute (not when `degraded audits: forbidden`), or `AUDIT_NOT_RUN` and
> stop. Say so before generating the plan, and carry the `AUDIT_DEGRADED` /
> `AUDIT_NOT_RUN` label into Step 6's ship handoff.

## Input modes

| Input shape | Mode |
|---|---|
| `/cycle <task description>` (no file path) | **FULL** — generate plan, audit it, wait for impl, audit code, ship |
| `/cycle plan <plan-file>` | **SKIP_PLAN** — plan exists; skip Step 1 only. Audit it (Step 2), then the Step 3 implementation gate (pause, or implement under `--autonomous`), audit code, ship |
| `/cycle code <plan-file>` | **SKIP_TO_CODE** — plan accepted + impl exist; skip Steps 1–3; audit code, validate UX, ship |
| `/cycle remediate <plan-file> --from <persona-test\|audit> <report>` | **REMEDIATE** — plan accepted; skip Steps 1–2; triage the report, focused fixes, focused audit, rerun affected journeys, ship — see Step R |
| `/cycle <plan-file>` (no `plan`/`code` keyword) | **AUTO** — detect by checking if any new code exists since plan was written |

**`/audit-plan` is never skipped by inference.** Only the explicit `code` or
`remediate` keyword skips it — typing it is the operator's declaration that the
plan is accepted. `/cycle` does not auto-detect "already accepted and unchanged"
(no record identifies the approved plan *content*) → `remediate-mode.md`
§"The accepted-plan skip" — read when asked to skip /audit-plan by inference.

## Flags, clustering detection and kickoff card

Optional flags:
- `--no-persona` — skip /persona-test (use when no live URL or backend-only)
- `--persona-url <url>` — explicit persona-test target. Use this for a repo that
  only sets `PERSONA_TEST_APP_URL` for CI/PR-preview but runs a normal local dev
  server otherwise (Step 5 would silently skip without it — see Step 5).
- `--no-uxlock` / `--no-ship` / `--max-rounds N` — see Usage
- `--autonomous` (alias `--implement`) — **opt-in**: autonomously implement + audit each §11 cluster, or the whole plan as one unit when it has no §11 block (Step 3 table). Step 7 stays the human's `/ship-checked`.
- `--ship` — with `--autonomous`: Step 7 may push + open ONE PR, never merge. Absent, nothing is pushed or published.
- `--cluster <ID>` — implement/audit a single declared cluster (human resume path).
- `--baseline-ref <sha>` — audit baseline for a resume where no `clusterStartRef` was captured (work already committed).
- `--authorize-stale-reaudit` — resume a halted autonomous run by re-processing exactly the `stale` clusters.
- `--no-cluster` — ignore any §11 block; fall back to the single-audit path.
- `--from persona-test <report.md>` | `--from audit <result.json>` — REMEDIATE only, required: the findings source. `--include-p2` widens the persona triage to P2.

**§11 detection**: parse the target plan for an `## 11. Execution Clustering`
block. If present (and not `--no-cluster`), set `hasClustering` and parse
the clusters + each cluster's derived file scope. This activates the
clustered-execution path (Step 0.7 preflight + Step 3 branch). Absent → the
classic linear flow below, unchanged.

Show kickoff card:

```
═══════════════════════════════════════
  /cycle — [MODE]
  Steps: plan → audit-plan → audit-code → persona-test → ux-lock → ship
  Skipped: --no-persona, --no-uxlock
═══════════════════════════════════════
```

(REMEDIATE's card reads `Steps: triage → fix → focused audit-code → rerun journeys → ux-lock → ship`
and `Skipped: plan, audit-plan (plan declared accepted by the remediate keyword)`.)
