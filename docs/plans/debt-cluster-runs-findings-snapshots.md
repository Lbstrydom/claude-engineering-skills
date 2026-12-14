# Plan: Debt cluster — run/finding store writers and arch snapshots
- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (js-ts; domain `stores`, plus the named caller files)
- **Schema changes**: none. No migration, no new DB suite.

## 0. Living record

### Progress
- [x] Verified all 24 section C entries; 13 closed (11 fixed, 2 duplicates), 1 already accepted-permanent.
- [x] Phase 1 split · [x] Phase 2 reads · [x] Phase 3 final-review atomicity and ownership · [x] Phase 4 small contracts

### Surprises & Discoveries
- The debt ledger for this repo lives only in the cloud store; there is no local `.audit/tech-debt.json`.
- `drift.mjs` and `duplicates.mjs` already exit 2 from `main().catch`, so the rethrow needed no change there.
- A killed backend makes a checked-out `withTx` client emit an unheard `error` (uncaughtException). Pre-existing in `db/query.mjs`; follow-up, not this plan.

### Decision Log
- 2026-12-13: `a27734e743b5` (absent column cached for the process lifetime) is not fixed here. Each CLI run is one process, and AGENTS.md already accepts module-global caches. Accept-permanent is Louis's call.
- 2026-12-13: `getActiveSnapshot` throws on a query fault instead of returning a discriminated result: null already means "no snapshot" to every caller.

### Outcomes & Retrospective
Pending.

### Idempotence and Recovery
Every phase is code and tests only; `git revert` restores it. Re-running a phase is safe.

## 1. Context Summary
Code trace (all at `02509088`):
- `scripts/lib/store/runs-findings.mjs` is 2,724 lines (baseline 2723) and holds run lifecycle, finding writes, final review, remediation, pass stats and reads.
- `getActiveSnapshot` catches every error and returns null (`scripts/lib/store/arch/snapshots.mjs:129-137`). `scripts/symbol-index/refresh.mjs:556` then skips copy-forward silently on a database blip, so an incremental run can publish a partial snapshot.
- `getRunFindings`/`getRunMeta` drop a column when its probe fails twice (`runs-findings.mjs:1953-1954`, `:2063`), so an adjudicated finding renders as unadjudicated.
- `recordFinalReviewFindings` writes verdict metadata after the primary transaction, outside its advisory lock (`:1161`), and ignores `partial`/`skippedFields` (`:1179`).
- `recordRunComplete`, `updateRunMeta`, `recordFindings`, `recordPassStats`, `adjudicateFinalReviewFinding`, `recordFinalReviewFix` take a run id with no owner check. The precedent is `scripts/lib/store/run-scope.mjs` (optional `repoId`).
- `recordAdjudicationEvent` inserts `event.remediationState` as is (`scripts/lib/store/adjudication-events.mjs`); the column is NOT NULL, so an omitted value rolls the whole ruling back, while the finding patch treats omitted as "keep".
- `getAuditRunWindowCounts` calls a count of runs `roundCount` (`:2640-2659`).
- `setActiveEmbeddingModel` checks truthiness only (`snapshots.mjs:145`).

## 2. Proposed Architecture

```mermaid
graph LR
  B[runs-findings.mjs barrel] --> L[runs-findings/run-lifecycle]
  B --> F[runs-findings/record-findings]
  B --> R[runs-findings/final-review]
  B --> M[runs-findings/remediation]
  B --> P[runs-findings/pass-stats]
  B --> Q[runs-findings/run-reads]
  R --> F
  R --> L
```

`runs-findings.mjs` becomes a re-export barrel with the same export names, so no importer changes (#2, #3, #18).

- Right-sizing. Band-aid: raise the size baseline. Over-built: a repository class over every table. Chosen: six modules along the responsibilities the file already names, functions moved unchanged.
- Read faults (#15): `getActiveSnapshot` logs the schema-fault note and rethrows. `null` keeps meaning cloud off, no repo row, or a corrupt pointer (already reported on stderr). An incremental refresh with no `prior.refreshId` is promoted to full in `finalizeRefreshMode`, whether or not `--since-commit` was given. The promotion returns `mode:'full'` with `sinceCommit:null`, the pair every downstream reader (extraction scope, touched set, publication) already treats as a whole-repo walk, so neither a corrupt pointer nor a new repo can publish a run without copy-forward. CLIs whose exit 2 means "cannot verify" (`drift.mjs`, `duplicates.mjs`) catch and exit 2, never 1. The security refresh and the three refresh callers let the error stop the run.
- `getRunFindings`/`getRunMeta` use `strictColumnExists`; `collect-audit-run` already maps a throw to `query_error`, `ship-run-facts` to a `why`.
- Final review (#14): metadata is written inside the primary transaction, under its lock, in a savepoint, so a metadata statement failure keeps the findings. The receipt is returned only after the outer COMMIT succeeds. After a caught savepoint failure one `SELECT 1` runs on the same client: an aborted transaction then throws instead of letting COMMIT turn silently into ROLLBACK. That throw, a lost connection or a failed COMMIT takes the existing primary-failure path (`findingsRecorded:false`; the outcome of a failed COMMIT is unknown, which the message says). The receipt carries `verdictPersisted:false` for a failed or foreign metadata write and `metaSkippedFields` for skipped columns; its one production caller, `runShadowAndPersist` in `final-review/shadow.mjs`, reports both as incomplete. A failed verdict write stays an accepted, reported gap, as today (the exact verdict remains in the review's `--out` JSON); no repair command is built, and re-running the review is a new review, not a repair. No durable-write writer is involved.
- Ownership (#7): optional `repoId` on `recordRunComplete`, `updateRunMeta`, `recordFindings`, `recordPassStats`, `updatePassStatsPostDeliberation`, `recordFinalReviewFindings` (checked first, on the transaction's connection, before either transaction writes), `adjudicateFinalReviewFinding` and `recordFinalReviewFix`, checked by `runOwnedBy(runId, repoId)` in `run-scope.mjs`. A run's `repo_id` never changes, so a preceding SELECT is sound. A foreign run returns each writer's existing failure shape with reason `foreign-run`. Threaded from the final-review CLIs, `final-review/shadow.mjs` and `finalize-outcomes.mjs`.
- Event row: inside `recordAdjudicationEvent`'s existing transaction, the pre-read becomes unconditional (`SELECT remediation_state ... FOR UPDATE`, before the patch), so the patch and the event see one row version. The event value is used when supplied; only an omitted one (null/undefined) falls back to the finding's valid current state, else `'pending'`, in one helper shared with `buildCreditLedgerRow` (#1, #5). An invalid supplied value is still rejected by the column CHECK and rolls back (`db-error`), unchanged. No caller changes.
- Rename `roundCount` to `runCount`. Complete consumer set (grep of scripts, tests, skills, docs): the query, `skill-census.mjs`, `cross-skill/commands/census.mjs`, `dashboard/schema.mjs`. The payload is generated and validated in the same run and never persisted, so no compatibility alias.
- `setActiveEmbeddingModel` requires a non-blank concrete id (not `isSentinel`) and a positive integer dimension.

## 6. Sustainability Notes
The barrel is the seam: a new store function goes in the module that owns its responsibility. `repoId` stays optional until every caller threads it.

## 7. File-Level Plan

### 7b. Implementation Phases
**Phase 1 — split**: Files: `scripts/lib/store/runs-findings.mjs` (modify), `scripts/lib/store/runs-findings/run-lifecycle.mjs` (create), `scripts/lib/store/runs-findings/record-findings.mjs` (create), `scripts/lib/store/runs-findings/final-review.mjs` (create), `scripts/lib/store/runs-findings/remediation.mjs` (create), `scripts/lib/store/runs-findings/pass-stats.mjs` (create), `scripts/lib/store/runs-findings/run-reads.mjs` (create), `.file-size-baseline.json` (modify, entry removed), and the tests that read the old file's source (repointed).
**Phase 2 — read faults**: Files: `scripts/lib/store/arch/snapshots.mjs` (modify), `scripts/lib/store/runs-findings/run-reads.mjs` (modify), `scripts/symbol-index/refresh-mode.mjs` (modify), `scripts/symbol-index/drift.mjs` (modify), `scripts/symbol-index/duplicates.mjs` (modify), `tests/dashboard-audit-run.test.mjs` (modify).
**Phase 3 — final review and ownership**: Files: `scripts/lib/store/run-scope.mjs` (modify), `scripts/lib/store/runs-findings/final-review.mjs` (modify), `scripts/lib/store/runs-findings/run-lifecycle.mjs` (modify), `scripts/lib/store/runs-findings/record-findings.mjs` (modify), `scripts/lib/store/runs-findings/pass-stats.mjs` (modify), `scripts/lib/final-review/shadow.mjs` (modify), `scripts/lib/cross-skill/commands/final-review.mjs` (modify), `scripts/lib/finalize-outcomes.mjs` (modify).
**Phase 4 — small contracts**: Files: `scripts/lib/store/adjudication-events.mjs` (modify), `scripts/lib/store/runs-findings/run-reads.mjs` (modify), `scripts/lib/store/skill-census.mjs` (modify), `scripts/lib/cross-skill/commands/census.mjs` (modify), `scripts/lib/dashboard/schema.mjs` (modify), `scripts/lib/store/arch/snapshots.mjs` (modify).

**Close-out (not a phase)**: `npm run bundle:deps`, `npm run guards:preflight`, full suite, `debt-resolve` the fixed ids.

## 8. Risk & Trade-off Register
- `scripts/lib/audit/legacy-production-audit.mjs` belongs to a sibling session, so its `recordRunComplete`/`recordFindings` calls stay unscoped (its run id comes from `recordRunStart`, which already refuses a foreign run). Follow-up.
- A transient database error now stops an arch refresh that previously went on with partial data. Intended.
- Splitting a hot file conflicts with concurrent edits to it; this session owns it.

## 9. Testing Strategy
- Unit, with injected fakes: export surface unchanged (`tests/learning-store-exports.test.mjs` stays green untouched); probe fails twice → `getRunFindings` rejects; incremental with no prior and `--since-commit` → full with `sinceCommit:null`; bad model/dim throws; event remediation state for omitted, present and invalid values.
- Real Postgres (`npm run db:local`, existing enrolled suites): `getActiveSnapshot` rejects on a query fault; a metadata failure keeps the findings and reports `verdictPersisted:false`; a transaction left aborted reports `findingsRecorded:false`; a foreign `repoId` writes nothing on each guarded writer; an omitted remediation state keeps the finding's value on the event row, a supplied one wins, an invalid one rolls back; a foreign and a matching owner on the whole final-review write; a corrupt pointer yields null.
- **Proof plan**: each behaviour test is seen failing before its change. The split's oracle is the unchanged suite plus an identical sorted export list before and after.
