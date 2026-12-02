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

Reused: the `sweepReverts` shape (pure planner + injectable deps + deterministic ids;
no cursor, §2.6); `submitLedgerEvent` (never an ad-hoc insert); `workItemFromPrBody` / `workItemFromBranch` (an explicit id wins);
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
    participant G as gh (this repo's PRs)
    participant S as pr-sweep.mjs (pure planners)
    participant DB as store (own_model_ledger, audit_runs, llm_call_provenance)
    M->>G: PRs updated in the last 30 d (number, head ref, state, created/merged/closed, merge sha, body)
    M->>G: commit shas, one GraphQL page per 50 PRs
    M->>DB: existing PR bindings (task/outcome rows by deterministic event_id)
    M->>S: planPrEvents(prs, bindings)
    S-->>M: events (purge_generation 0) and binding conflicts
    M->>DB: recordLedgerEvents: shared purge lock, barrier check, ON CONFLICT event_id DO NOTHING
    M->>DB: code runs of this repo in the window
    M->>S: planAuditLinks(prs, bindings, runs)
    S-->>M: one link per run, or ambiguous / conflict
    M->>DB: linkAuditRuns: shared purge lock, barrier check, NULL-only UPDATE, provenance inherit
    M->>DB: ledger sweep-reverts (observe merged outcomes)
```

### 2.1 The work item IS the pull request (#5 single source of truth)

One work item per PR. On first observation its id is, in order:

1. the PR body's `Work-Item: <uuidv7>` footer, or the head ref's `wi-<uuidv7>` segment: an **explicit** id always wins,
   so the mint path keeps working where a coordinator uses it;
2. otherwise a **derived UUIDv7**: the 48-bit timestamp is the PR's `createdAt` ms, and the 74 "random" bits are taken
   from `sha256("pr-work-item:" + repoName + "#" + number)`. It is a valid UUIDv7 (the schema needs one), time-ordered like
   a minted id, and **deterministic**: two sweeps, two hosts or a replay derive the same id (#13 idempotency).

`derivePrWorkItemId(repoName, number, createdAtMs)` lives beside `mintUuidV7` in `work-item.mjs` and shares its bit layout
(it calls `mintUuidV7(createdAtMs, bytes)`), so there is one encoder.

**The binding is durable once written.** A PR's metadata can change after it is first seen (a `Work-Item:` footer added
later, a renamed head ref), and the fleet path and the sweep can observe it at different times. So the binding is read
back, not recomputed: `readPrBindings({repoName, prNumbers})` returns the `work_item_id` of any existing row among that
PR's three deterministic event ids (§2.2). If one exists, every later event and link for the PR uses it. If the id
resolved now differs from it, nothing is rewritten: the PR is reported as `conflict:binding-changed` with both ids, for an
operator to settle (re-binding a PR means a purge of the old item, which is out of this plan's scope). Both producers
(sweep and `trainMergeEvents`) do the same lookup, so observation order cannot fork a PR into two work items. Tests
cover sweep-first, train-first and footer-added-later.

### 2.2 Events (structural only, #4 no hardcoding of content)

| Event | When | `event_id` | payload |
|---|---|---|---|
| `task` (`task_kind: 'chip'`, `brief_ref: 'pr:<n>'`) | PR exists | `prEventId(repo, n, 'task')` | structural; `event_at` = PR `createdAt` |
| `outcome` `merged` (`ref: 'pr:<n>'`, `merge_sha`) | PR merged | `prEventId(repo, n, 'merged')` | `event_at` = `mergedAt` |
| `outcome` `abandoned` (`ref: 'pr:<n>'`) | PR closed unmerged | `prEventId(repo, n, 'abandoned')` | `event_at` = `closedAt` |

`prEventId` is `uuidV5("pr-event:" + repo + "#" + n + ":" + kind)`. No PR title or body text is stored: every field is an
id, an enum, a `pr:` ref or a sha, so the events are `structural` and valid for every repo flag. `actor: 'system'`,
`coordinator: coordinatorFor(repo)`, and `session_ref: 'pr-sweep'` marks them as derived (no schema change: the column
exists), which §2.7 uses to label the measurement a proxy.

**Lifecycle.** The ledger is append-only. A PR closed unmerged, then reopened and merged, carries both an `abandoned` and
a `merged` outcome; the **current** outcome of a work item is the one with the latest `event_at`, and a `merged` outcome
always supersedes an earlier `abandoned` one. `readChipTasks` already treats either as completed, so chip-launch is
unaffected; anything that reads an outcome's kind goes through one helper, `currentOutcome(rows)`. A merged outcome then
goes through the existing `sweep-reverts` observation window, unchanged.

**No legacy rows to converge.** `own_model_ledger` holds 0 `outcome` rows (measured 2026-12-02, §1), so no train event
with a random id exists to deduplicate. The implementation re-runs that count before shipping Phase 1; a non-zero count
stops the phase and comes back as a decision, never a silent migration.

### 2.3 Audit linkage (P0's "work_item_id ≥ 95% of chip-run audits")

Linkage is computed per run from a **complete candidate set**, then written once. Each sweep loads every PR of this repo
updated in the last 30 days (§2.6) and every code run of this repo created in that window, and `planAuditLinks` (pure)
decides each run with this precedence:

1. the run already has a `work_item_id` (explicit, or linked earlier): **never rewritten**. If the evidence now points to
   a different work item, the run is counted `conflict:linked-elsewhere`, not changed;
2. **sha evidence**: `audited_sha` (else `commit_sha`) is one of exactly one PR's commits → that PR. This is what links
   the 241 detached-`HEAD` runs, whose branch says nothing. Shas of two or more PRs → `ambiguous`, left NULL;
3. **branch evidence**: `branch` equals the head ref of PRs whose window `[createdAt − 14 d, closedAt or now]` contains
   the run's `created_at`. Exactly one → that PR; two or more → `ambiguous`, left NULL. There is no "latest PR wins".

Sha evidence outranks branch evidence because it names the audited content, and a head ref can be reused. Each sweep
recomputes the whole window, so a competing PR that appears later is seen next time and the affected runs are counted as
conflicts rather than silently kept wrong. The envelope reports counts by basis (`sha`, `branch`), `ambiguous`,
`conflict:linked-elsewhere`, and `skipped.purged`.

`linkAuditRuns(links, {repoName})` writes in **one transaction**: `UPDATE audit_runs SET work_item_id = $id WHERE id = $run
AND work_item_id IS NULL`, then a repo-scoped provenance repair, `UPDATE llm_call_provenance p SET work_item_id =
r.work_item_id FROM audit_runs r WHERE p.audit_run_id = r.id AND p.work_item_id IS NULL AND r.work_item_id IS NOT NULL
AND r.repo_id = $repo`. The repair covers every linked run, including runs linked earlier and provenance rows that arrived
after their run was linked, so a late row is picked up on the next sweep (#13: rerunnable, NULL-only).

### 2.4 Fleet land converges on the same event

`trainMergeEvents` uses `prEventId(repo, n, 'merged')` and resolves its work item through `readPrBindings` first, then
§2.1's resolution (it needs `createdAt`; `workItemOfPr` already calls `gh pr view` and adds `createdAt` to its `--json`
list). A PR landed by `ship-train` and later seen by the sweep is therefore **one** row on **one** work item, whichever
observes it first, and `readFleetMerges` counts every merge whichever path landed it.

### 2.5 Purge safety (security-relevant)

`recordLedgerEvents` already checks barriers **atomically**: inside its transaction it takes the shared purge advisory
lock (a purge takes it exclusively), reads the barriers, and refuses any event whose `purge_generation` is below its
scope's barrier (`scripts/lib/store/own-model-ledger.mjs:75-92` (origin/main 2026-12-02)). The gap is only the stamp: a
sweep that stamped the current generation would pass the check and re-insert a purged PR.

So every PR-derived event (sweep and train alike) is stamped `purge_generation: 0`, as a re-derivable fact with no source
event. Any barrier at all on its work item or repo then refuses it in that same transaction, so a purge that lands at
any moment, before or after planning, wins. No pre-read is needed for correctness; the planner skips nothing, and the
refusals come back as receipts (`refused: purged-scope`) counted in the envelope.

`linkAuditRuns` follows the same protocol: in its transaction it takes the shared purge lock, reads the barriers for the
repo and the target work items, and drops every link to a barriered item before its UPDATEs.

Existing links are not removed by a purge today: `own_model_purge` deletes ledger rows only and leaves
`audit_runs.work_item_id` / `llm_call_provenance.work_item_id` (ids, no content) in place. Whether a purge should also
clear them is a policy change to the purge function, so it is decision D-2 (§10), not part of this plan.

### 2.6 Where and how often it runs

A new maintenance check `ledger-pr-sweep` (not `sourceRepoOnly`; `requiredEnv: ['AUDIT_DB_URL']`; it needs `gh`, and
`gh` absent or unauthenticated is `unavailable`, never a pass). It runs in each repo for **its own PRs** (`gh pr list` in
the cwd). It is deliberately not a CES-side sweep over every repo: measured 2026-12-02, gh's active account here cannot
see storyline's private repo, and a store-wide sweep from one machine would be blind to exactly such repos. The check runs
`cross-skill.mjs ledger sweep-prs` then `ledger sweep-reverts`.

**No cursor.** Every sweep re-reads a fixed 30-day window (`PR_SWEEP_WINDOW_DAYS`). Events are idempotent and linkage is
NULL-only, so re-reading costs nothing in correctness, and it removes the cursor's failure modes: a run created after
its PR was swept is linked next time, there are no ties to break, and a sweep that fails half-way leaves nothing to
roll back (the next run redoes it). The first run covers the last 30 days; older history is not backfilled (P0 measures
7 days).

**Budget, measured 2026-12-02 on CES** (`gh pr list --state all --search updated:>=…`, `gh api graphql`): 252 PRs
updated in 30 days (239 merged, 12 closed unmerged, 1 open, 0 reused head refs); one GraphQL page of 50 PRs with
`commits(first:100)` took 2.4 s. The sweep fetches at most `PR_SWEEP_MAX_PRS = 400` PRs (8 pages, about 20 s), well
inside the maintenance check timeout. Two truncations are reported, never hidden: more PRs than the cap →
`partial:pr-list-truncated` and linkage is restricted to runs newer than the oldest PR read; a PR with more than 100
commits → its sha set is partial, it is counted `commits-truncated`, and only branch evidence can link its runs. A
GraphQL rate-limit or 5xx is retried once, then the check is `unavailable` for that run (nothing partial is written for
the page that failed; earlier pages' writes stand, being idempotent).

**Cadence.** Maintenance runs weekly as a whole (`maintenance-checks.mjs` has no per-check cadence). §2.7 bounds the
measurement by the last sweep, so a weekly sweep is honest but leaves up to a week of runs unmeasured. Whether to run the
sweep more often is decision D-3 (§10).

### 2.7 Reconciliation reads what now exists

- **Chip launch is a proxy here, and is labelled one.** A PR-derived task is a record that a PR exists, not an observed
  chip start, and its outcome comes from the same PR, so a repo whose tasks are all derived cannot show a chip-launch
  gap. `reconcileChipLaunch` splits starts by source (`session_ref = 'pr-sweep'` vs minted) and a group whose starts
  are all derived is `proxy:pr-derived`, never `ok`. Minted starts keep today's verdicts. Whether the P0 Go row accepts
  the proxy is decision D-1 (§10); until then the report states it.
- **Fleet land** likewise reports merges by source (`session_ref`), so a PR merge count is never read as a measured
  landing start.
- **New `audit-linkage` group** in `capture:completeness`: eligible runs are this window's code runs that are older than
  2 days (time for a PR to open) **and** created before that repo's last sweep (the latest `ingested_at` of its
  `session_ref = 'pr-sweep'` rows, a lower bound, since a sweep that inserts nothing new does not move it). Of those,
  how many carry `work_item_id`. The verdict is `ok` at ≥ 95% (the P0 number); `unmeasured:no-sweep` when the repo has
  never been swept; `unmeasured` with 0 eligible runs; otherwise `partial:unlinked`, with the count and the top
  unlinked branches. Runs on the default branch are excluded (no PR names them).

## 6. Sustainability Notes

- **Assumption: every chip ends in a PR.** Chips that never open one stay invisible: no start, nothing to reconcile.
  This is stated in the report (§2.7, proxy label), never read as zero loss. If the app ever exposes a session-start hook
  with the branch, a minted `task` from it would make chip launch measured rather than a proxy; the seam is
  `readPrBindings` (a minted id bound before the PR opens is found and reused).
- **Assumption: GitHub is the forge.** `pr-sweep.mjs` takes its PR list through one injected dependency, so another
  forge means a second adapter, not a rewrite (#20).
- `wi-` minting stays valid and wins when present, so the playbook step is no longer load-bearing but is not broken.

### Right-sizing gate

- **Band-aid**: add `ledger mint` to every coordinator brief and hope it is followed. This is the status quo that
  produced zero rows.
- **Over-engineered**: a GitHub webhook receiver writing events in real time, a new PR-index table, or app-side session
  telemetry.
- **Chosen**: a windowed, idempotent PR sweep in the maintenance path that already runs, with the binding read back
  from the ledger rows it writes (no new table, no migration). It serves the current requirement: P0's Go row cannot be
  measured without task and outcome rows and linked audits.

## 7. File-Level Plan

| File | Intent | Key exports / change | Why |
|---|---|---|---|
| `scripts/lib/ledger/work-item.mjs` | modify | `derivePrWorkItemId(repo, n, createdAtMs)`, `prEventId(repo, n, kind)` | one encoder, deterministic ids (#5, #13) |
| `scripts/lib/ledger/pr-sweep.mjs` | create | `planPrEvents(prs, {repoName, bindings})`, `planAuditLinks(prs, bindings, runs)`, `currentOutcome(rows)` (pure); `sweepPrs({cwd, deps})` | sibling of `sweep.mjs`; injectable gh/store deps (#11) |
| `scripts/lib/store/own-model-ledger.mjs` | modify | `readPrBindings({repoName, prNumbers})` | durable binding §2.1 |
| `scripts/lib/store/work-item-linkage.mjs` | create | `readLinkableRuns({repoName, sinceMs})`, `linkAuditRuns(links, {repoName})`: purge-locked, NULL-only, provenance repair, counts | §2.3, §2.5 |
| `scripts/lib/audit-store-writers.mjs` | modify | register `linkAuditRuns` | AGENTS.md store-write rule |
| `scripts/lib/cross-skill/commands/ledger.mjs` | modify | verb `sweep-prs` (`--dry-run` prints the plan, writes nothing) | the one writer surface for the ledger |
| `scripts/lib/cross-skill/registry.mjs` | modify | add `sweep-prs` to the verb list | registry is the CLI contract |
| `scripts/lib/fleet/ledger-hook.mjs` | modify | `trainMergeEvents` uses `prEventId`, `readPrBindings`, `derivePrWorkItemId`, `purge_generation: 0`; `workItemOfPr` asks for `createdAt` | §2.4 one row per merge |
| `scripts/maintenance-checks.mjs` | modify | `ledger-pr-sweep` check | §2.6 |
| `scripts/lib/store/capture-completeness-queries.mjs` | modify | `readAuditLinkage({days, repo})`; `session_ref` in `readChipTasks` / `readFleetMerges` | §2.7 |
| `scripts/lib/capture/completeness.mjs` | modify | `reconcileAuditLinkage(rows)`; proxy split in `reconcileChipLaunch` / `reconcileFleetLand` | §2.7 |
| `scripts/lib/capture/report.mjs` | modify | render `audit-linkage` and the proxy labels | §2.7 |
| `skills/fleet/references/decision-ledger.md` | modify | the sweep is the default producer and `mint` is optional | prose matches the code (then `npm run skills:regenerate`) |
| `docs/runbooks/local-maintenance-checks.md` | modify | `ledger-pr-sweep` row | runbook table |
| `tests/ledger-pr-sweep.test.mjs` | create | ids, binding, lifecycle, planner, linkage precedence, budget/truncation, CLI envelope | Tier 3 seam tests |
| `tests/ledger-pr-sweep.db.test.mjs` | create | real-Postgres cases (§9) | DB behaviour the pure tests cannot see |
| `scripts/db-test-container.mjs` | modify | enrol `tests/ledger-pr-sweep.db.test.mjs` in its `*_SUITE_FILES` | two-edit rule |
| `.github/workflows/postgres-parity.yml` | modify | enrol the same suite | two-edit rule |
| `tests/relocation-guard.test.mjs` | modify | import tests for `pr-sweep.mjs` and `work-item-linkage.mjs` | relocation contract (library modules) |
| `tests/capture-completeness.test.mjs` | modify | audit-linkage verdicts, proxy labels | |
| `tests/own-model-ledger.test.mjs` | modify | train merge and sweep collapse to one `event_id` on one work item, both orders | |
| `tests/maintenance-checks.test.mjs` | modify | the new check's entry and `unavailable` without `gh` | |

No new CLI entry point: `sweep-prs` is a verb of `cross-skill.mjs`, which is already in `CLI_SMOKE_SET`.

### 7b. Implementation Phases

**Phase 1 — Deterministic ids, durable binding, events**: `derivePrWorkItemId`, `prEventId`, `readPrBindings`, the pure
`planPrEvents` and `currentOutcome`, and `trainMergeEvents` moved onto the same ids and binding. Starts by re-counting
legacy `outcome` rows (§2.2). Files: `scripts/lib/ledger/work-item.mjs` (modify),
`scripts/lib/ledger/pr-sweep.mjs` (create), `scripts/lib/store/own-model-ledger.mjs` (modify),
`scripts/lib/fleet/ledger-hook.mjs` (modify), `tests/ledger-pr-sweep.test.mjs` (create),
`tests/own-model-ledger.test.mjs` (modify), `tests/relocation-guard.test.mjs` (modify).

**Phase 2 — Sweep execution**: `sweepPrs` with gh/store deps, the 30-day window, the budget and truncation reporting,
the `sweep-prs` verb with `--dry-run`. Files: `scripts/lib/ledger/pr-sweep.mjs` (modify),
`scripts/lib/cross-skill/commands/ledger.mjs` (modify), `scripts/lib/cross-skill/registry.mjs` (modify),
`tests/ledger-pr-sweep.test.mjs` (modify).

**Phase 3 — Audit linkage writer**: `planAuditLinks`, `readLinkableRuns`, `linkAuditRuns` (purge-locked, NULL-only,
provenance repair), writer registration, the DB suite. Files: `scripts/lib/store/work-item-linkage.mjs` (create),
`scripts/lib/audit-store-writers.mjs` (modify), `scripts/lib/ledger/pr-sweep.mjs` (modify),
`tests/ledger-pr-sweep.test.mjs` (modify), `tests/ledger-pr-sweep.db.test.mjs` (create),
`scripts/db-test-container.mjs` (modify), `.github/workflows/postgres-parity.yml` (modify),
`tests/relocation-guard.test.mjs` (modify).

**Phase 4 — Measurement and scheduling**: `audit-linkage` reconciliation, proxy labels, report, the `ledger-pr-sweep`
maintenance check, playbook and runbook prose. Files: `scripts/lib/store/capture-completeness-queries.mjs` (modify),
`scripts/lib/capture/completeness.mjs` (modify), `scripts/lib/capture/report.mjs` (modify),
`scripts/maintenance-checks.mjs` (modify), `skills/fleet/references/decision-ledger.md` (modify),
`docs/runbooks/local-maintenance-checks.md` (modify), `tests/capture-completeness.test.mjs` (modify),
`tests/maintenance-checks.test.mjs` (modify).

**Close-out (not a phase)**: `npm run skills:regenerate`; `npm run guards:preflight`; run `ledger sweep-prs --dry-run`
once in CES and read the plan, then live, and read `capture:completeness --days 7`.

## 8. Risk & Trade-off Register

- **Coverage is PR-bounded, and chip launch is a proxy.** A chip without a PR is invisible, and a derived start cannot
  show a gap. Both are labelled in the report (§2.7), never read as a pass; D-1 decides whether P0 accepts that.
- **Binding drift** (footer added later, renamed ref, two producers) → the first written binding wins; a disagreement is
  `conflict:binding-changed`, reported, never rewritten (§2.1).
- **Branch reuse / shared commits** → precedence sha > branch, a run with two candidates stays NULL as `ambiguous`, and a
  later competitor shows up as `conflict:linked-elsewhere` (§2.3).
- **Purge races** → refused atomically at the write, under the existing shared purge lock, for events and links alike
  (§2.5). Existing links survive a purge today (D-2).
- **gh cost and rate limits** → measured budget, hard caps, truncation reported, one retry then `unavailable` (§2.6).
- **Backfill writes to `audit_runs`**: NULL-only, repo-scoped, one transaction, and reversible (the derived id is
  recomputable). It never touches a row that already has an id.
- **Consumers without opt-in** (storyline today) are not swept until `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` is set there
  (D-4).
- Deferred: real-time capture (a webhook); session-start tasks without a PR; history older than 30 days.

## 9. Testing Strategy

- **Unit (pure)**: `derivePrWorkItemId` is a valid UUIDv7, deterministic, and differs per repo and per PR; an explicit
  footer or `wi-` id wins on first observation; `planPrEvents` maps open → task, merged → task + merged, closed →
  task + abandoned; every payload validates against `PersistedPayload.structural`; ids are stable across two calls.
- **Binding**: an existing binding wins over a footer added later (`conflict:binding-changed`, nothing emitted for the
  new id); sweep-first and train-first both end on one work item and one merged `event_id`.
- **Lifecycle**: close → reopen → merge yields `abandoned` then `merged`, and `currentOutcome` returns `merged`.
- **Linkage**: sha match links a detached run; branch match inside the window links, outside it does not; a sha in two
  PRs, or a reused branch with overlapping windows, stays NULL as `ambiguous`; a run already linked elsewhere is counted
  `conflict:linked-elsewhere` and unchanged; the same result whatever order the PRs arrive in.
- **Budget**: more PRs than `PR_SWEEP_MAX_PRS` → `partial:pr-list-truncated` and linkage limited to the covered period;
  a PR with > 100 commits → `commits-truncated`; a rate-limited page → one retry, then `unavailable`.
- **DB-gated** (`tests/ledger-pr-sweep.db.test.mjs`, real Postgres, enrolled in both lists):
  - repo isolation: a link for repo A never touches repo B's runs or provenance;
  - repeated sweeps insert nothing new and change no row;
  - NULL-only: a run with an explicit id is untouched;
  - provenance repair: a provenance row inserted after its run was linked gets the id on the next sweep;
  - transaction failure: an error mid-`linkAuditRuns` leaves no run half-linked;
  - **purge race (Tier 3, security)**: a purge committed between planning and write → the events are refused
    (`purged-scope`) and the links dropped; two sweeps after a purge insert nothing; with the `purge_generation: 0` stamp
    replaced by the current generation, the test fails (negative control).
- **Proof plan** (`references/proof-oracle.md`):

  | Behaviour | Oracle | Pass condition | Evidence |
  |---|---|---|---|
  | chip-launch becomes measurable | `capture:completeness --days 7` after one sweep | chip-launch status `proxy:pr-derived` (or a measured verdict for minted starts), not `unmeasured:zero-starts` | report line, `measured` |
  | fleet-land becomes measurable | same | merges > 0, split by source | report line |
  | audit linkage | `audit-linkage` group | ≥ 95% of eligible runs, or a named shortfall | report line plus top unlinked branches |
  | purge holds | DB purge-race test, and its negative control | passes; the control fails | test output |
  | no duplicate outcome rows | `SELECT repo_name, payload->>'ref', payload->>'kind', count(*) FROM own_model_ledger WHERE kind='outcome' GROUP BY 1,2,3 HAVING count(*) > 1` | 0 rows | query output |

## 10. Open decisions for Louis

None of these blocks the build: each has a default the plan implements, and the report states which applies.

- **D-1 — Does P0's Go row accept PR-derived chip-launch and fleet-land as proxies?** Default: no. The groups report
  `proxy:pr-derived`, which the Go evaluation reads as not yet met; real starts would need a session-start hook from the
  app (§6). Alternative: amend `own-model-full-capture.md` §9 to accept the proxy for P0 and require measured starts at P1.
- **D-2 — Should a purge also clear `audit_runs.work_item_id` and `llm_call_provenance.work_item_id`?** Default: no
  (today's behaviour: ids stay, ledger rows go; new links to a purged item are refused, §2.5). Changing it is a migration
  of `own_model_purge` and its own plan.
- **D-3 — Sweep cadence.** Default: weekly, with the maintenance run, and the linkage measurement bounded by the last
  sweep. Alternative: also launch the sweep detached from `guards:preflight` on every push (about 20 s, measured budget),
  which keeps the 7-day reading near-complete.
- **D-4 — Storyline's opt-in** (`AUDIT_LOOP_WEEKLY_MAINTENANCE=1` in its `.env`). Default: unchanged, and storyline is
  reported as not swept.

## 11. Execution Clustering

- **Cluster A** — Phases 1–2 — fix-gate: yes
  - Coupling: the deterministic ids, the durable binding and the `purge_generation: 0` stamp are one contract that the
    sweep submits. The sweep cannot be audited apart from the ids and binding it writes.
- **Cluster B** — Phases 3–4 — fix-gate: final
  - Coupling: the linkage writer produces exactly what the `audit-linkage` reconciliation measures, and the proxy labels
    read the `session_ref` the events carry. Auditing them together lets the wiring pass see each write and its reader.
- **Final gate**: the consolidated Gemini review over the union diff.
