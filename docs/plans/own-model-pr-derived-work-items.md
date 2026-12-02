# Plan: Own-model P0 — PR-derived work items (chip-launch, fleet-land and audit linkage under today's workflow)
- **Date**: 2026-12-02
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend
- **Depends on**: docs/plans/own-model-full-capture.md — this closes three of its P0 Go criteria; it builds on PR #575 (merged 2026-12-02 as `c8edfd8e`: opportunistic maintenance from `guards:preflight`, the `ledger-flush` check)
- **Target domain(s)**: `fleet`, `scripts`, `shared-lib`, `stores`
- ⚠ **Cross-domain work**: it touches the ledger (shared-lib), its store reads and writes (stores), the fleet hook, and maintenance (scripts). Every crossing below is intentional.

Detected scope: backend; stack `js-ts`.

## 1. Context Summary

### The problem, measured

P0's Go row (`own-model-full-capture.md` §9) requires `work_item_id` on ≥ 95% of chip-run audits, ledger rows, and
reconciled chip-launch and fleet-land starts. Measured 2026-12-02 on store `d5a9d07b` (one store holds all four repos):

| Figure | Value | Command / source | Label |
|---|---|---|---|
| `own_model_ledger` `task` rows / `outcome` rows | 0 / 0 (14 `decision` rows, last 2026-11-22) | `SELECT kind, count(*) FROM own_model_ledger GROUP BY kind` | measured |
| `audit_runs.work_item_id` filled, 7 d, code runs | 0 of 882 | `count(work_item_id)` over `audit_runs` | measured |
| `llm_call_provenance.work_item_id` filled, 7 d | 0 of 10,211 | same over `llm_call_provenance` | measured |
| branches carrying `wi-<uuidv7>` | 0 | `workItemFromBranch` over `audit_runs.branch`, 7 d | measured |
| `capture:completeness` chip-launch / fleet-land | `unmeasured:zero-starts` / `unmeasured:zero-starts` | `node scripts/capture-completeness.mjs report --days 7` | measured |
| code runs with a `branch` | 882 of 882; **241 read `HEAD`** (detached: pinned worktrees, fixtures, sandboxes) | `count(*) FILTER (WHERE branch='HEAD')` | measured |
| code runs with `audited_sha` | 877 of 882 (every detached run but one has one) | `count(audited_sha)` | measured |

### Why it is zero (root cause)

The work-item id is designed to be minted by the coordinator (`ledger mint` / `ledger task`, the prose step in
`skills/fleet/references/decision-ledger.md`) and carried by a `wi-<id>` branch and a `Work-Item:` PR footer. Merge
outcomes are recorded only by `ship-train land` (`recordTrainLandings`, `scripts/lib/fleet/ledger-hook.mjs:129`
(origin/main 2026-12-02)). Today's workflow reaches neither:

- chips are started from the desktop app, so no coordinator runs `ledger mint`, and no branch is named `wi-…`;
- PRs are merged with `gh pr merge`, never `ship-train land`.

The producers exist, but nothing calls them. A prose step that nobody runs is a producer that does not exist. The fix
derives the events from an artefact every chip already produces, its **pull request**, rather than from a step the
workflow skips.

### Code Trace

- Work-item grammar: `UUIDV7`, `workItem` schema `scripts/lib/ledger/schemas.mjs:34,40` (origin/main). `isWorkItemId`,
  `workItemFromBranch`, `workItemFromPrBody`, `uuidV5`, `observationEventId` in `scripts/lib/ledger/work-item.mjs:50-95`.
- Task / outcome payloads: `taskStruct {task_kind ∈ TASK_KINDS, brief_ref: ref}`, `outcomeStruct {kind ∈ OUTCOME_KINDS,
  ref, merge_sha}`, `REF_GRAMMAR` allows `pr:<n>` (`schemas.mjs:28-58`). Structural projection: `structuralPayload`
  `scripts/lib/ledger/repo-shape.mjs:37`. No narrative field is needed, so the events are valid even for a repo that forbids content.
- Event submit path: `submitLedgerEvent` (`scripts/lib/ledger/submit.mjs`) → `recordLedgerEvents`
  (`scripts/lib/store/own-model-ledger.mjs:70-110`), which checks `own_model_purge_barrier` by work item and by repo.
- Existing derived-event precedent: `sweepReverts` / `planObservations` (`scripts/lib/ledger/sweep.mjs:39-70`). Deterministic
  UUIDv5 ids collapse duplicate sweeps on `event_id UNIQUE`, and the verb is wired in
  `scripts/lib/cross-skill/commands/ledger.mjs:154-166`.
- Merge outcome today: `trainMergeEvents` (`ledger-hook.mjs:71`) builds `outcome(merged)` with a random `event_id`;
  `workItemOfPr` (`ledger-hook.mjs:117`) reads body footer, then `wi-` branch.
- Reconciliation reads: `readChipTasks`, `readFleetMerges` (`scripts/lib/store/capture-completeness-queries.mjs:60-79`);
  verdicts `reconcileChipLaunch` (`scripts/lib/capture/completeness.mjs:112-135`).
- Audit side: `audit_runs.work_item_id` (migration `supabase/migrations/20261026120000_own_model_telemetry_slice1.sql:23`)
  is set only from `OWN_MODEL_WORK_ITEM_ID` / a `wi-` branch (`ownModelWorkItemPatch`, `resolveWorkItemId`,
  `work-item.mjs:75-112`). `audit_runs.branch`, `audited_sha` and `commit_sha` exist and are filled (table above).
- Maintenance runner: `CHECKS` in `scripts/maintenance-checks.mjs`; #575 adds the consumer-eligible `ledger-flush` check
  and the opportunistic launch from `guards:preflight`.

### Patterns reused vs new

Reused: the `sweepReverts` shape (pure planner + injectable deps + deterministic ids + a cursor in the local ledger
state); `submitLedgerEvent` (never an ad-hoc insert); `workItemFromPrBody` / `workItemFromBranch` (an explicit id wins);
the maintenance `CHECKS` table. New: one module, `scripts/lib/ledger/pr-sweep.mjs`, plus one store writer for the audit
backfill.

### Neighbourhood considered

`get-neighbourhood` (k 8, coverage `verified`): every candidate was in the `review` band (below the repo's noise floor):
`workItemOfPr`, `trainMergeEvents`, `recordTrainLandings`, `fleetDecisionEvent`, `coordinatorFor` (`ledger-hook.mjs`),
`bindAuditRun` (`scripts/lib/ship-train/provenance.mjs`), `deriveOccurrencesFromGit` (`scripts/lib/debt-git-history.mjs`).
Decision: **extend** `ledger-hook.mjs`'s `coordinatorFor` / `workItemFromPrBody` by import, and **reuse**
`trainMergeEvents` with a deterministic id (§2.4). The sweep itself is a sibling of `sweep.mjs`, not an extension of it:
it reads GitHub, where `sweep.mjs` reads git ancestry.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
    participant M as maintenance-checks (ledger-pr-sweep)
    participant S as pr-sweep.mjs (pure planner)
    participant G as gh (this repo's PRs)
    participant L as submitLedgerEvent
    participant DB as store (own_model_ledger, audit_runs, llm_call_provenance)
    M->>G: gh pr list --state all, updated since cursor
    G-->>M: PRs (number, head ref, created/merged/closed, merge sha, body)
    M->>G: PR commit shas (budgeted)
    M->>DB: purge barriers for repo + derived work items
    M->>S: planPrEvents(prs, barriers)
    S-->>M: task + outcome events, linkage keys
    M->>L: submit each event (deterministic event_id)
    L->>DB: insert, ON CONFLICT event_id DO NOTHING
    M->>DB: backfill work_item_id WHERE NULL, by (repo, branch) or audited_sha IN PR commits
    M->>DB: ledger sweep-reverts (observe merged outcomes)
```

### 2.1 The work item IS the pull request (#5 single source of truth)

One work item per PR. Its id is, in order:

1. the PR body's `Work-Item: <uuidv7>` footer, or the head ref's `wi-<uuidv7>` segment: an **explicit** id always wins,
   so the mint path keeps working where a coordinator uses it;
2. otherwise a **derived UUIDv7**: the 48-bit timestamp is the PR's `createdAt` ms, and the 74 "random" bits are taken
   from `sha256("pr-work-item:" + repoName + "#" + number)`. It is a valid UUIDv7 (the schema needs one), time-ordered like
   a minted id, and **deterministic**: two sweeps, two hosts or a replay derive the same id (#13 idempotency).

`derivePrWorkItemId(repoName, number, createdAtMs)` lives beside `mintUuidV7` in `work-item.mjs` and shares its bit layout
(it calls `mintUuidV7(createdAtMs, bytes)`), so there is one encoder.

### 2.2 Events (structural only, #4 no hardcoding of content)

| Event | When | `event_id` | payload |
|---|---|---|---|
| `task` (`task_kind: 'chip'`, `brief_ref: 'pr:<n>'`) | PR exists | `uuidV5("pr-task:" + repo + "#" + n)` | structural; `event_at` = PR `createdAt` |
| `outcome` `merged` (`ref: 'pr:<n>'`, `merge_sha`) | PR merged | `uuidV5("pr-outcome:" + repo + "#" + n + ":merged")` | `event_at` = `mergedAt` |
| `outcome` `abandoned` (`ref: 'pr:<n>'`) | PR closed unmerged | `uuidV5("pr-outcome:" + repo + "#" + n + ":abandoned")` | `event_at` = `closedAt` |

No PR title or body text is stored: every field is an id, an enum, a `pr:` ref or a sha, so the events are `structural`
and valid for every repo flag. `actor: 'system'`, `coordinator: coordinatorFor(repo)`.

A merged outcome then goes through the existing `sweep-reverts` observation window, unchanged.

### 2.3 Audit linkage (P0's "work_item_id ≥ 95% of chip-run audits")

After the events are submitted, a store writer sets `work_item_id` **only where it is NULL** (it never overwrites an
explicit id), for the PR's repo:

- `audit_runs` where `branch = headRefName` and `created_at` ∈ [PR `createdAt` − 14 d, PR `closedAt`/now]; **or**
  `audited_sha` ∈ the PR's own commit shas (this catches the 241 detached-`HEAD` runs, whose branch says nothing);
- `llm_call_provenance` rows whose `audit_run_id` was just linked: they inherit the run's id.

A branch name reused by two PRs is resolved by the time window plus "latest PR wins", and a run matching two PRs by sha
is left NULL and counted as `ambiguous`, never guessed (#5, the rule `ledger-hook.mjs` already states).

### 2.4 Fleet land converges on the same event

`trainMergeEvents` gets the same deterministic `event_id` as §2.2's merged outcome, and resolves the work item through
the same §2.1 function (which needs `createdAt`; `workItemOfPr` already calls `gh pr view` and adds `createdAt` to its
`--json` list). A PR landed by `ship-train` and later seen by the sweep is therefore **one** row, not two, and
`readFleetMerges` counts every merge whichever path landed it.

### 2.5 Purge safety (security-relevant)

`recordLedgerEvents` refuses an event older than its scope's barrier, but a sweep stamps the CURRENT generation, so a
purged work item would be re-derived next week and re-inserted. The sweep therefore reads `own_model_purge_barrier`
for the repo and every derived work item **before** planning, and drops any PR whose work item or repo has a barrier.
The drop is counted in the envelope (`skipped.purged`). A test proves a purged PR stays purged across two sweeps.

### 2.6 Where it runs

A new maintenance check `ledger-pr-sweep` (not `sourceRepoOnly`; `requiredEnv: ['AUDIT_DB_URL']`; it needs `gh`, and
`gh` absent or unauthenticated is `unavailable`, never a pass). It runs in each repo for **its own PRs** (`gh pr list` in
the cwd). It is deliberately not a CES-side sweep over every repo: measured 2026-12-02, gh's active account here cannot
see storyline's private repo, and a store-wide sweep from one machine would be blind to exactly such repos. The check
runs `cross-skill.mjs ledger sweep-prs` then `ledger sweep-reverts`. The cursor (`prSweepCursor`, the max `updatedAt` seen) lives in the
ledger state file beside `sweepCursor`.

### 2.7 Reconciliation reads what now exists

- `readChipTasks` is unchanged: a PR task with an open PR is `open`, a merged or abandoned one is `completed`.
- New `audit-linkage` group in `capture:completeness`: of the code runs in the window on a non-default branch, or on a
  detached `HEAD`, created more than 2 days ago (time for a PR to open), how many carry `work_item_id`. The
  verdict is `ok` at ≥ 95% (the P0 number); `unmeasured` with 0 eligible runs; otherwise `partial:unlinked`, which
  reports the count and the top unlinked branches.

## 6. Sustainability Notes

- **Assumption: every chip ends in a PR.** Chips that never open one stay invisible: no start, nothing to reconcile.
  This is stated in the report (§5 "where we cannot see"), never read as zero loss. If the app ever exposes a
  session-start hook with the branch, a `task` from it can carry the same derived id once the PR exists (it would need
  the PR number, so today it cannot); the seam is `derivePrWorkItemId`.
- **Assumption: GitHub is the forge.** `pr-sweep.mjs` takes its PR list through one injected dependency, so another
  forge means a second adapter, not a rewrite (#20).
- `wi-` minting stays valid and wins when present, so the playbook step is no longer load-bearing but is not broken.

### Right-sizing gate

- **Band-aid**: add `ledger mint` to every coordinator brief and hope it is followed. This is the status quo that
  produced zero rows.
- **Over-engineered**: a GitHub webhook receiver writing events in real time, or app-side session telemetry.
- **Chosen**: a weekly, idempotent PR sweep in the maintenance path that already runs. It serves the current
  requirement: P0's Go row cannot be measured without task and outcome rows and linked audits.

## 7. File-Level Plan

| File | Intent | Key exports / change | Why |
|---|---|---|---|
| `scripts/lib/ledger/work-item.mjs` | modify | `derivePrWorkItemId(repo, n, createdAtMs)`, `prEventId(repo, n, kind)` | one encoder, deterministic ids (#5, #13) |
| `scripts/lib/ledger/pr-sweep.mjs` | create | `planPrEvents(prs, {repoName, barriers})` (pure), `planAuditLinks(prs)` (pure), `sweepPrs({cwd, deps})` | sibling of `sweep.mjs`; injectable gh/store deps (#11) |
| `scripts/lib/store/own-model-ledger.mjs` | modify | `readPurgeBarriers({repoName, workItems})` | purge safety §2.5 |
| `scripts/lib/store/work-item-linkage.mjs` | create | `linkAuditRunsToWorkItems(links)`: NULL-only UPDATE of `audit_runs` + `llm_call_provenance`, returns counts incl. `ambiguous` | store write, registered in `scripts/lib/audit-store-writers.mjs` (or exempted with a reason) |
| `scripts/lib/audit-store-writers.mjs` | modify | register the new writer | AGENTS.md store-write rule |
| `scripts/lib/cross-skill/commands/ledger.mjs` | modify | verb `sweep-prs` | the one writer surface for the ledger |
| `scripts/lib/cross-skill/registry.mjs` | modify | add `sweep-prs` to the verb list | registry is the CLI contract |
| `scripts/lib/fleet/ledger-hook.mjs` | modify | `trainMergeEvents` uses `prEventId` + `derivePrWorkItemId`; `workItemOfPr` asks for `createdAt` | §2.4 one row per merge |
| `scripts/maintenance-checks.mjs` | modify | `ledger-pr-sweep` check | §2.6 |
| `scripts/lib/store/capture-completeness-queries.mjs` | modify | `readAuditLinkage({days, repo})` | §2.7 |
| `scripts/lib/capture/completeness.mjs` | modify | `reconcileAuditLinkage(rows)` | §2.7 |
| `scripts/lib/capture/report.mjs` | modify | render the `audit-linkage` group | §2.7 |
| `skills/fleet/references/decision-ledger.md` | modify | say the sweep is the default producer and `mint` is optional | prose matches the code (then `npm run skills:regenerate`) |
| `docs/runbooks/local-maintenance-checks.md` | modify | `ledger-pr-sweep` row | runbook table |
| `tests/ledger-pr-sweep.test.mjs` | create | planner, ids, barrier, linkage, ambiguity, CLI envelope | Tier 3 seam tests |
| `tests/capture-completeness.test.mjs` | modify | audit-linkage verdicts | |
| `tests/fleet-ledger-hook.test.mjs` (existing name, to confirm) | modify | train merge and sweep collapse to one `event_id` | |

### 7b. Implementation Phases

**Phase 1 — Deterministic PR work items and events**: `derivePrWorkItemId`, `prEventId`, the pure `planPrEvents`, and
`trainMergeEvents` moved onto the same ids. Files: `scripts/lib/ledger/work-item.mjs` (modify),
`scripts/lib/ledger/pr-sweep.mjs` (create), `scripts/lib/fleet/ledger-hook.mjs` (modify),
`tests/ledger-pr-sweep.test.mjs` (create).

**Phase 2 — Sweep execution with purge safety**: barrier read, `sweepPrs` with gh/store deps, cursor, the `sweep-prs`
verb. Files: `scripts/lib/store/own-model-ledger.mjs` (modify), `scripts/lib/ledger/pr-sweep.mjs` (modify),
`scripts/lib/cross-skill/commands/ledger.mjs` (modify), `scripts/lib/cross-skill/registry.mjs` (modify),
`tests/ledger-pr-sweep.test.mjs` (modify).

**Phase 3 — Audit linkage writer**: `planAuditLinks`, the NULL-only backfill, writer registration. Files:
`scripts/lib/store/work-item-linkage.mjs` (create), `scripts/lib/audit-store-writers.mjs` (modify),
`scripts/lib/ledger/pr-sweep.mjs` (modify), `tests/ledger-pr-sweep.test.mjs` (modify).

**Phase 4 — Measurement and scheduling**: `audit-linkage` reconciliation and report, the `ledger-pr-sweep` maintenance
check, playbook and runbook prose. Files: `scripts/lib/store/capture-completeness-queries.mjs` (modify),
`scripts/lib/capture/completeness.mjs` (modify), `scripts/lib/capture/report.mjs` (modify),
`scripts/maintenance-checks.mjs` (modify), `skills/fleet/references/decision-ledger.md` (modify),
`docs/runbooks/local-maintenance-checks.md` (modify), `tests/capture-completeness.test.mjs` (modify),
`tests/maintenance-checks.test.mjs` (modify).

**Close-out (not a phase)**: `npm run skills:regenerate`; `npm run guards:preflight`; run `ledger sweep-prs` once in CES
read-only (`--dry-run`), then live, and read `capture:completeness --days 7`.

## 8. Risk & Trade-off Register

- **Coverage is PR-bounded.** A chip without a PR is invisible. Accepted and stated: P0's denominator is chip-run
  audits, which the linkage group measures against all non-default-branch and detached runs, so an unlinked audit shows
  up as a shortfall, never as a pass.
- **Branch reuse / sha collision** → time window, latest PR wins, and `ambiguous` left NULL and counted.
- **gh rate limits**: one `pr list` page per run plus at most N commit lookups under a time budget. When the budget
  runs out, the remaining PRs are `deferred` (the cursor does not advance past them), never silently dropped.
- **Backfill writes to `audit_runs`**: NULL-only, scoped to one repo, and reversible (the derived id is recomputable).
  It never touches a row with an explicit id.
- **Consumers without opt-in** (storyline today) are not swept until `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` is set there.
  That is Louis's call, and it is stated in the report rather than read as clean.
- Deferred: real-time capture (a webhook); session-start tasks without a PR.

## 9. Testing Strategy

- **Unit (pure)**: `derivePrWorkItemId` is a valid UUIDv7, deterministic, and differs per repo and per PR; an explicit
  footer or `wi-` id wins; `planPrEvents` maps open → task only, merged → task + merged, closed → task + abandoned;
  every payload validates against `PersistedPayload.structural`; ids are stable across two calls.
- **Purge (Tier 3, security)**: a barrier on the work item or repo yields zero events and `skipped.purged`; two sweeps
  after a purge insert nothing.
- **Linkage**: branch match inside the window links; outside it does not; a detached run links by `audited_sha`; a run
  matching two PRs stays NULL and is `ambiguous`; an explicit id is never overwritten.
- **Convergence**: `trainMergeEvents` and the sweep emit the same `event_id` for one merged PR.
- **DB-gated**: one assertion on real Postgres for the NULL-only UPDATE (enrolled in `db-test-container.mjs`'s
  `*_SUITE_FILES` and `postgres-parity.yml`, per the two-edit rule).
- **Proof plan** (`references/proof-oracle.md`):

  | Behaviour | Oracle | Pass condition | Evidence |
  |---|---|---|---|
  | chip-launch becomes measurable | `capture:completeness --days 7` after one sweep | chip-launch status ≠ `unmeasured:zero-starts` | report line, `measured` |
  | fleet-land becomes measurable | same | fleet-land merges > 0 | report line |
  | audit linkage | `audit-linkage` group | ≥ 95% of eligible runs, or a named shortfall | report line plus top unlinked branches |
  | purge holds | red test with the barrier check removed | test fails without it | test output |
  | no duplicate merge rows | `SELECT payload->>'ref', count(*) FROM own_model_ledger WHERE kind='outcome' GROUP BY 1 HAVING count(*) > 1` | 0 rows | query output |

## 11. Execution Clustering

- **Cluster A** — Phases 1–2 — fix-gate: yes
  - Coupling: the deterministic ids and the purge check are one contract. The sweep cannot be audited apart from the
    ids it submits or the barrier that filters them.
- **Cluster B** — Phases 3–4 — fix-gate: final
  - Coupling: the linkage writer produces exactly what the `audit-linkage` reconciliation measures. Auditing them
    together lets the wiring pass see the write and its reader.
- **Final gate**: the consolidated Gemini review over the union diff.
