# Plan: Store writers — audit-population identity + optional repo scoping
- **Date**: 2026-12-13
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (stack: js-ts; domains `stores`, `audit-orchestration` — cross-domain, intentional: `finalize-outcomes.mjs` is the only caller of the writers being fixed)

Closes debt `b317f770f683` (partial identity in reconciliation writes) and `6706b21a3335` (repository scope bypass). Sibling umbrella `9a7558b435e2` (lossy identity) is mentioned, **not** closed: its artifact-path family-collapse half was never verified.

## 1. Context Summary

**Neighbourhood considered** (`get-neighbourhood`, coverage verified, all `review` band, nothing above the noise floor): `recordRunStart`/`repoIdentityMatches` (`scripts/lib/store/runs-findings.mjs:253-335`, a4ec98da-era main `4419fd80`) is the one precedent for a repo guard; `commitMoved` (`scripts/lib/store/runs-findings-results.mjs:127`) is the precedent for the `EXISTS (SELECT 1 FROM audit_runs r WHERE r.id = f.run_id AND r.repo_id = $n)` shape. Reuse both shapes; write no new identity oracle.

**Claim check on main `4419fd80`** (measured by reading the code):

| Claim | Verdict | Evidence |
|---|---|---|
| `b317f770f683` — mark writers select by `(run_id, fingerprint)` only | **still true** | `markRunFindingsNeedsTriage` / `markRunFindingsAutoDismissed` (`runs-findings.mjs:1572-1640`): `WHERE run_id=$1 AND finding_fingerprint = ANY($2)`. Row identity is `(run_id, fingerprint, pass_name, COALESCE(bucket,''))` (migrations `20260812090000`, `20260812100000`). |
| `6706b21a3335` — `recordRunStart` accepts a run id of another repo | **fixed** | `repoIdentityMatches` refusal at `runs-findings.mjs:270-285`, and again on the 23505 race path. |
| `6706b21a3335` — dashboard reads by run id alone | **still true** | `getRunMeta` / `getRunFindings` (`runs-findings.mjs:2016`, `2125`) take only `runId`; `scripts/build-dashboard.mjs:161` passes nothing else. |
| `6706b21a3335` — adjudication / suppression paths accept another repo's run id | **still true, narrow** | `recordAdjudicationEvent` (`scripts/lib/store/adjudication-events.mjs:226`) → `selectFindingRow` (`scripts/lib/store/finding-identity.mjs:127`), whose doc states "No repoId option: runId already repo-scoping by construction". `recordSuppressionEvents` inserts by `runId` (`runs-findings-results.mjs:98`). |
| `6706b21a3335` — "verification fix relies on a repo-scoped SELECT" | **false** (already refuted in the debt's own rationale) | atomic `EXISTS` inside the UPDATE. |

**What the identity gap actually is (b317).** The mark writers serve the audit ledger reconciliation (`finalizeRoundOutcomes`, `scripts/lib/finalize-outcomes.mjs:222-235`). A run's `audit_findings` hold the audit population (pass_name `structure`/`wiring`/`be-*`/`merged`, bucket NULL) **and** the final-review populations (`final-review`, `final-review-shadow`, buckets set), and the same fingerprint legitimately recurs across them. The UPDATE therefore can stamp `needs_triage` / `auto_dismissed` on a final-review row whose adjudication lives in a different workflow (`scripts/lib/store/finding-disposition.mjs`). I rejected "carry `(fingerprint, passName)` pairs from the caller": the enriched finding's `pass` is the wave name, but the persisted `pass_name` is the wave name **or** `'merged'` (`scripts/lib/audit-store-writers.mjs:173`), so a pair match would silently skip rows — a worse failure than the one fixed. The honest identity is the **population**: audit population = `pass_name` not in the final-review pair. Same fingerprint across audit pass names is the same finding and stays flagged together.

**Single-tenant honesty (b6706).** The store is single-tenant but multi-repo; run ids are minted UUIDs, so a cross-repo write needs a mis-threaded id. `finding-identity.mjs`'s "by construction" note is true of a correctly threaded id, not of a mis-threaded one — `recordRunStart` already conceded that. The fix is defence in depth at the data-access boundary, **optional** per call (a missing `repoId` keeps today's behaviour, so no consumer repo breaks mid-rollout), required nowhere new in v1.

## 2. Proposed Architecture

Band-aid extreme: patch only the two UPDATEs. Over-built extreme: a required `repoId` on every store API plus an RLS-style session variable. **Chosen**: one tiny shared SQL-fragment module, an optional `repoId` on the six APIs that take an externally supplied run id, and the population predicate on the two UPDATEs. Current requirement served: the two open debts (#1 DRY via one helper, #7 validation at the boundary, #14 backward compat, #11 testable).

```mermaid
graph LR
  CLI[build-dashboard / write-code-outcomes / cross-skill plans] -->|repoId optional| FO[finalize-outcomes.mjs]
  CLI --> CAR[collect-audit-run.mjs]
  FO --> MW[markRunFindings* writers]
  FO --> OS[outcome-sync -> recordAdjudicationEvent]
  CAR --> RD[getRunMeta / getRunFindings]
  MW --> RS[store/run-scope.mjs]
  RD --> RS
  OS --> FI[selectFindingRow] --> RS
```

`scripts/lib/store/run-scope.mjs` exports `runRepoGuard(runCol, params, repoId)` (pushes the param, returns the `EXISTS` clause or `''`) and `FINAL_REVIEW_PASSES` + `auditPopulationGuard(params)` (`pass_name <> ALL($n::text[])`). `scripts/lib/model-eval/shadow-overlap.mjs` re-exports `FINAL_REVIEW_PASSES` from it (one definition, not two).

## 3. Execution model
Operations independent; no cross-chain atomicity needed. Each writer stays a single statement, fail-open as today (`{updated:0}` on error is unchanged and already logged).

## 4. Sustainability Notes
Optional-then-required is the migration path: once every caller threads `repoId`, flipping it required is a one-line check per API. A new write path must take `runRepoGuard` — add that sentence to `finding-identity.mjs`'s doc, replacing the "by construction" claim.

## 5. File-Level Plan and Implementation Phases

**Phase 1 — shared fragment module**: Files: `scripts/lib/store/run-scope.mjs` (create), `scripts/lib/model-eval/shadow-overlap.mjs` (modify, re-export `FINAL_REVIEW_PASSES`), `tests/store-run-scope.test.mjs` (create, pure unit tests).
**Phase 2 — writers**: Files: `scripts/lib/store/runs-findings.mjs` (modify — net-neutral line count: replace inline predicates with the helper, trim redundant comment lines; `markRunFindings*` gain a trailing `{repoId}`, `getRunMeta`/`getRunFindings` read `deps.repoId`, `auditRunExists` gains `{repoId}`), `scripts/lib/store/finding-identity.mjs` (modify — optional `repoId` key, doc corrected), `scripts/lib/store/adjudication-events.mjs` (modify — 4th arg `{repoId}` forwarded to `selectFindingRow`), `scripts/lib/store/runs-findings-results.mjs` (modify — suppression guard).
**Phase 3 — thread callers**: Files: `scripts/lib/finalize-outcomes.mjs` (modify — `repoId` arg to `finalizeRoundOutcomes`, forwarded to the mark writers and `store.recordAdjudicationEvent`), `scripts/lib/outcome-sync.mjs` (modify — forward `repoId` in `writeCloudOutcomes`), `scripts/write-code-outcomes.mjs` (modify), `scripts/lib/cross-skill/commands/plans.mjs` (modify — `auditRunExists(runId, {repoId})` so an unknown-for-this-repo run is `UNKNOWN_RUN`), `scripts/lib/dashboard/collect-audit-run.mjs` (modify), `scripts/build-dashboard.mjs` (modify — resolve `canonicalRepoId(root)` as `collect-telemetry.mjs:889` does).
**Phase 4 — DB proof**: Files: `tests/control-marker-acceptance-db.test.mjs` (modify — extend the already-enrolled DB suite; **no new suite, so no second enrolment edit**), `tests/run-unification.test.mjs` (modify — no-DB guard tests), `tests/store-finding-identity.test.mjs` (modify).
**Caller inventory and failure behaviour (audit-plan R1 H1).** Canonical source for every first-party entry point is the one `debt-resolve.mjs:166-169` already uses: `resolveRepoForStore({profile: generateRepoProfile()})` → `repoRowId` (the dashboard uses `canonicalRepoId(root)`). Entry points: `scripts/write-code-outcomes.mjs`, `scripts/lib/cross-skill/commands/plans.mjs` (finalize-outcomes), `scripts/openai-audit.mjs` (finalizePriorRoundOutcomes/finalizeRoundOutcomes), `scripts/build-dashboard.mjs`, `scripts/lib/audit-store-writers.mjs` (suppression). **One key domain (Gemini G1).** `canonicalRepoId(root)` (`scripts/lib/dashboard/collect-telemetry.mjs:232`) is `getRepoIdByUuid(resolveRepoIdentity(root).repoUuid).id` — the `audit_repos.id` row id, the same value as `resolveRepoForStore(...).repoRowId` and the one `audit_runs.repo_id` stores. Phase 3 does not duplicate the private helper: `scripts/build-dashboard.mjs` calls `resolveRepoForStore` like the others, and a real-Postgres test runs `collectAuditRun`/`getRunMeta` with the resolver's actual output (not a hand-typed id). **Resolution failure FAILS CLOSED at first-party entry points (code-audit R1, supersedes the earlier "non-fatal" wording).** The resolver (`scripts/lib/store/run-repo-id.mjs`, placed under `store/` for the layering gate) returns null after a `[repo-scope] UNVERIFIED` stderr line; `captureRoundOutcomes` and `write-code-outcomes` then skip the cloud half, `finalize-outcomes` (cross-skill) throws `REPO_UNVERIFIED`, and the dashboard returns a `repo_unverified` cliError. The library-level `repoId` stays OPTIONAL (absent = unscoped, today's behaviour) — a documented v1 limit; spilled v1 suppression artifacts replay unguarded.
**Outcome contract (audit-plan R1 H3).** The two mark writers return `{ok, updated}` (`ok` is NEW and authoritative throughout this plan, including the §7 oracles): `ok:true, updated:0` = no matching row (including a foreign repo); `ok:false, error:<message>` = operational/schema failure (today's catch blocks, which returned a bare `{updated:0}`). `finalizeRoundOutcomes` logs `ok:false` as a failure and does not count it as "nothing to reconcile"; exports stay the same names. Existing `deepEqual({updated:0})` assertions (found by grep in `tests/run-unification.test.mjs` and the finalize tests) are updated in the same commit to the `{ok:true, updated:0}` shape; the **export surface and call signatures** are what stay unchanged, so `learning-store-exports` / durability-call-site pins stay green untouched.
**Population predicate (audit-plan R1 H4).** Phase 1 begins with a census on the real store: `SELECT pass_name, bucket IS NULL AS primary, count(*) FROM audit_findings GROUP BY 1,2` — the audit population is whatever remains after excluding every non-audit writer's pass names (`final-review`, `final-review-shadow`, `model-ab-%` (LIKE pattern, `%` is the wildcard; `_` and `\` escaped), `plan-baseline`, any others the census shows). The predicate is `COALESCE(pass_name,'') NOT LIKE ALL($n::text[])` over those patterns (NULL pass_name is classified as audit, deliberately, and tested); the census output is pasted into the PR. No bucket constraint (an un-migrated store has no column; `strictColumnExists` would add a probe for no gain once pass_name is exact).

**Close-out (not a phase)**: `npm run guards:preflight`; confirm `npm run size:ratchet:gate` and `npm run db:enrolment:gate` unchanged; `debt-resolve` both ids after the PR is open.

`recordSuppressionEvents` is **in scope** (audit-plan R1 H2: an FK proves the run exists, not whose it is). It stays on the `{applied, rows, reason?, error?}` receipt contract (NOT the `{ok, ...}` shape — that applies to the two mark writers only) and gains an optional `{repoId}`; when given, one `SELECT 1 FROM audit_runs WHERE id=$1 AND repo_id=$2` precedes the INSERT and a miss returns `{applied:false, rows:0, reason:'foreign-run'}` (terminal, distinct from `write-failed`); `'foreign-run'` is deliberately a FAILURE, NOT a decline (code-audit R1: a wrong-repo caller must not hide as a supported degraded mode); the durability test lists it under FAILURES. The `audit.suppressionEvents` enqueue site that builds `payload` (found by grep in Phase 2) must populate `payload.repoId` from the run's resolved repo; a test asserts the payload carries it. Threaded from `scripts/lib/audit-store-writers.mjs` (payload carries `repoId` when the caller has it). Files: `scripts/lib/store/runs-findings-results.mjs` (modify), `scripts/lib/audit-store-writers.mjs` (modify, Phase 2).

## 6. Risk & Trade-off Register
- Optional `repoId` means an un-threaded caller is still unguarded — accepted v1 limit; the plan threads every in-repo caller, consumers inherit via sync.
- `FINAL_REVIEW_PASSES` exclusion changes which rows the mark writers touch (final-review rows no longer flagged). Intended; pinned by a test on both sides.
- `runs-findings.mjs` is size-ratcheted (2793): any net growth fails `size:ratchet:gate`; the baseline is **not** raised — extract or trim until net ≤ 0.
- A schema error on the guard (`audit_runs.repo_id` is long-standing) is not swallowed as "no rows": existing catches keep logging; no new bare `catch`.

## 7. Testing Strategy / Proof plan
Failing-test-first, on a disposable DB via `npm run db:local` (INC-002; never a global `AUDIT_DB_TEST_URL`).
1. **b317 oracle**: seed one run with the same fingerprint as an audit row (`merged`, bucket NULL, no outcome) and a `final-review-shadow` row (bucket set). Before: both flagged. After: only the audit row. Negative control: the same fingerprint under two audit pass names is still flagged on both.
2. **b6706 oracle**: seed runs for repos A and B; `markRunFindingsNeedsTriage(runB, fps, {repoId: A})` → `{updated:0}`, rows untouched; with `{repoId: B}` → updated. Same for `recordAdjudicationEvent` (`no-match`), `getRunMeta`/`getRunFindings` (`null`), `auditRunExists`.
3. **Unchanged-behaviour pin**: omitting `repoId` behaves as today (existing tests in `tests/run-unification.test.mjs`, `tests/learning-store-exports.test.mjs`, `tests/audit-store-durability-call-site.test.mjs` stay green — export surface is unchanged).
4. Instrument check (verification-discipline §3): each regression test's defect-revealing assertion (the b317 final-review row not being flagged; the foreign-repo write being refused) is first seen **failing** on main. Positive and compatibility controls (matching repo updates; omitted `repoId` behaves as before; both audit-pass rows still flagged) are expected to **pass** on main and are recorded as such — each mutation is assigned to its NEGATIVE assertion: dropping the repo guard must turn red the foreign-repo-untouched test; dropping the population exclusion must turn red the final-review/`model-ab-%`-row-untouched test (with a pass-name pattern unit test that `model-ab-structure` matches and `model-abstract` does not). Positive controls are not mutation-sensitive and are not claimed to be.

## 8. Acceptance
Both oracles pass on a real Postgres; `npm test` + `guards:preflight` green; `runs-findings.mjs` line count ≤ 2793; no baseline edited.

## Outcome as built (code-audit R1/R2)
- Mark writers live in `scripts/lib/store/run-reconcile.mjs` (re-exported from `runs-findings.mjs`, which shrank 2793→2723); they return `{ok, updated, reason?, error?}`: missing runId or non-array fingerprints → `ok:false, bad-input`; foreign run → `ok:false, foreign-run`; a reconcile failure makes `finalizeRoundOutcomes` report `cloudOk:false`.
- `getRunFindings` returns `null` (not `[]`) for a foreign run; the population predicate derives from `FINAL_REVIEW_PASSES`.
- Dismissed with reasons: no code updates `audit_runs.repo_id` (no TOCTOU); RLS is bypassed by the runtime role by design; `shadow-overlap`'s own audit-pass definition is pre-existing and independent.
