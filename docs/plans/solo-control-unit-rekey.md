# Plan: Solo-control external findings keyed by audit unit (debt e2500821a9ba)
- **Date**: 2026-12-13
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (stack: js-ts, Postgres migration)
- **Target domain(s)**: `solo-control`, `scripts`, `supabase`

## 1. Context Summary

**Claim (verified true on main 4419fd80, 2026-12-13).** Discovery yields units keyed `(audited_sha, audited_tree)`
(`scripts/lib/solo-control/store-queries.mjs` `partitionDiscoveredRows`), but `commit_sha` is HEAD at capture, i.e. the
PARENT of a dirty-tree audit, so several audit rounds on one HEAD share one `commit_sha`. The external-findings read
(`EXTERNAL_FINDINGS_SQL`) selects from `model_ab_finding_scores`, whose live definition
(`supabase/migrations/20260701140000_model_ab_v2.sql`, unchanged since; no later migration redefines it) carries no
`audited_sha`/`audited_tree`, and keys `DISTINCT ON (v.commit_sha, v.arm, v.canonical_id)` and `commit_sha = ANY($2)`.
So in `cmdMerge` (`scripts/solo-control-audit.mjs` ~1846-1990) the A/B/C findings of every round on that HEAD collapse
into one commit's rows: the newest round's row wins per canonical id and a round-1 finding can be scored against
round-2's solo findings. Deferred as H8/H21 in `docs/plans/solo-control-leads-2026-11-22.md`.

**Code Trace (4419fd80).** `cmdMerge` -> `soloRuns[].perCommit[{sha, unitKey}]` (written by `cmdRun`, `unitKey` =
`resumeKey` = `auditedSha:auditedTree` for discovered units, bare sha for manual) -> `fetchExternalFindings(commits)`
-> `ext` rows (`commit_sha`) -> `allRows[].commit` -> `rowsByCommit` / `clusterKeyOf` / blind sheet `commit` column /
`known-defects.json` matching (all commit-keyed, and curated defect data is commit-keyed by design).

**Neighbourhood considered.** `partitionDiscoveredRows` and `extractAuditedDiff` are the unit-identity precedents:
*extend* `store-queries.mjs`'s sibling module (same domain, same identity pair) rather than a new concept; no
near-duplicate of a "scope rows to units" helper exists (`review` band for everything else).

**Overlap, not duplicated.** `6fc7cbad53c6` (view migration + per-unit REPO identity), `e107664684ab` (repo_id predicate),
`6153b57e92d6` (carry unitKey into ledger/merge or fail loudly), `d0106ff614c0` (resume filter by unitKey). This plan owns
the audit-IDENTITY columns on the view and the merge-time unit scoping; repo identity stays with 6fc7cbad53c6.
`6153b57e92d6`'s "or fail loudly" half is delivered here.

## 2. Proposed Architecture

**Right-sizing.** *Band-aid:* a log line when two rounds share a HEAD (the conflation still happens). *Over-built:*
re-key the whole merge/sheet/score/ledger/known-defects chain by unit (touches the human sheet, the score map and
curated commit-keyed ground truth in a 2217-line file that may not grow). *Chosen:* (a) expose the identity on the view
(additive, appended columns), (b) scope the external rows to the units the solo runs actually covered, so a stray round's
rows can no longer leak in, and (c) REFUSE when one commit key would still stand for two units downstream, naming them.
The current requirement is a merge that is correct or loud, never silently conflated (principle #15 error handling,
#1 SSOT for the unit key: one helper, `unitKeyOf`).

```mermaid
graph LR
  V[model_ab_finding_scores + audited_sha, audited_tree] --> Q[EXTERNAL_FINDINGS_SQL]
  Q --> S[unit-scope.mjs scopeExternalToUnits]
  P[soloRuns perCommit.unitKey] --> S
  S -->|rows filtered to covered unit; unattributable counted| M[cmdMerge]
  S -->|commit with >=2 units| R[refuse exit 4 unless --allow-unit-conflation]
```

**Behaviour of `scopeExternalToUnits(extRows, soloRuns, {allowConflation})` (pure).**
1. `unitsByCommit`: from every solo run's `perCommit` entries, `sha -> Set(unitKey)` counting only keys containing `:`
   (discovered units). Manual commits (bare-sha key) have no entry and are passed through unchanged.
2. A commit with >=2 distinct unit keys is *conflated*: downstream is commit-keyed, so refuse (`refuse:true`, message
   names each commit and its units and the escape hatch) unless `allowConflation`, in which case pre-change behaviour
   (no scoping for that commit) with a loud warning.
3. A commit with exactly one unit: keep only ext rows whose `audited_sha:audited_tree` equals it; count dropped rows
   (other tree, or NULL identity = unattributable) and report the count; never silently.
4. `EXTERNAL_FINDINGS_SQL`: select `v.audited_sha, v.audited_tree` and add both to `DISTINCT ON` and `ORDER BY` so
   re-audits of different units stop colliding inside the query itself.

**Migration** (`supabase/migrations/20261213120000_model_ab_finding_scores_unit_identity.sql`): `CREATE OR REPLACE VIEW
model_ab_finding_scores` re-stating the live body with `r.audited_sha, r.audited_tree` appended at the END of the
select list (Postgres only allows appended columns). Unqualified names, no non-core objects (schema-portable).
Idempotent. `model_ab_effectiveness` / `model_ab_arm_cost` do not read it, so no dependent is touched.

## 6. Sustainability Notes
Assumes `audit_runs.audited_*` stays the unit identity (`target-identity.mjs`). Not done here, deliberately: the blind
sheet, score map, ledger and known-defects remain commit-keyed; a commit with several units is refused rather than
fanned out. A per-unit sheet is the follow-up if the refusal ever fires on real data (file as debt if so).

**Accepted limit (Louis, 2026-12-14; debt `e2500821a9ba`, accepted-permanent)**: #655 refuses (exit 4) any commit
that stands for two or more audit units, so nothing is mixed silently. The per-unit blind sheet, score map and
scoring are not built. **Reopen** if that refusal fires on real data.

## 7. File-Level Plan / 7b Implementation Phases

**Phase 1 — Schema + query**: expose unit identity on the view and select it. Files:
`supabase/migrations/20261213120000_model_ab_finding_scores_unit_identity.sql` (create),
`scripts/lib/solo-control/store-queries.mjs` (modify),
`tests/fixtures/expected-schema.json` (modify; regenerated, not hand-edited),
`tests/solo-control-unit-scope.db.test.mjs` (create; real-Postgres assertion the columns exist and `EXTERNAL_FINDINGS_SQL` runs).

**Phase 2 — Unit scoping + merge wiring**: Files: `scripts/lib/solo-control/unit-scope.mjs` (create),
`scripts/solo-control-audit.mjs` (modify, net-neutral or shrink; ratchet baseline may only go DOWN),
`tests/solo-control-unit-scope.test.mjs` (create).

**Close-out (not a phase)**: enrol the db test in `scripts/db-test-container.mjs` `*_SUITE_FILES` AND
`.github/workflows/postgres-parity.yml` (two edits); `npm run parity:expected-schema` via disposable DB; update
`.file-size-baseline.json` only if the file shrinks; mark debt `e2500821a9ba` resolved (view/join half) and file the
residual (per-unit sheet) only if warranted.

## 11. Execution Clustering
- **Cluster A** — Phases 1 — fix-gate: yes
  - Coupling: the migration, the SQL string and the schema fixture must agree on the column names.
- **Cluster B** — Phases 2 — fix-gate: final
  - Coupling: the helper consumes the new `audited_sha`/`audited_tree` row fields and the merge wiring consumes the helper.
- **Final gate**: consolidated Gemini review over the union diff.

## 8. Risk & Trade-off Register
- Dropping NULL-identity ext rows for a unit-keyed commit could empty arm A -> existing apparatus-gap refusal fires
  (loud, correct: discovery only ever emits commits with full identity, and B/C/A rows of a shadow run share one run).
- Refusing multi-unit commits may block a merge that used to "work" while conflating; `--allow-unit-conflation` keeps it available, logged.
- Size ratchet: wiring is ~6 lines; offset by moving the cmdMerge double-count/ext handling lines into the helper.

## 9. Testing Strategy (proof plan)
- Red first: `tests/solo-control-unit-scope.test.mjs` — two units on one HEAD refuses and names both; one unit drops
  other-tree and NULL-tree rows and counts them; manual commit passes through; `allowConflation` passes through with a
  warning; fixture rows derived from the SQL's real column list (`EXTERNAL_FINDINGS_SQL` text asserted to select and
  `DISTINCT ON` the identity columns).
- Real Postgres (`npm run db:local`): the view exposes `audited_sha`/`audited_tree`, and a two-round fixture returns one
  row per unit from `EXTERNAL_FINDINGS_SQL`. Negative control: the test fails against the pre-migration view.
- No spend-bearing run; `solo-control-*` existing suites stay green; `npm run size:ratchet:gate`, `parity:check-coupling`.
