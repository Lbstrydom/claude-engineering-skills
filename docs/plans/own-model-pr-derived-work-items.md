# Plan: Own-model P0 — PR-derived work items (chip-launch, fleet-land and audit linkage under today's workflow)
- **Date**: 2026-12-02
- **Status**: Draft
- **Audit**: GPT 3 rounds + Gemini APPROVE (§12); §10 decisions taken by Louis 2026-12-03 (after the gate)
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
    M->>G: close/reopen timeline per PR (GraphQL, 50 PRs a page, nested pages when needed)
    M->>DB: unlinked code runs of this repo in the window
    M->>G: PRs containing each run's sha (associatedPullRequests, 50 shas a page)
    M->>G: metadata + timeline for sha-candidate PRs not in the list
    M->>S: planPrEvents(all PRs)
    S-->>M: events per PR (purge_generation 0)
    M->>DB: recordLedgerEvents (insertLedgerEventsTx): per-PR locks, re-read binding, shared purge lock, barrier check, insert
    M->>S: planAuditLinks(prs, shaPrs, runs)
    S-->>M: one PR per run, or ambiguous
    M->>DB: linkAuditRuns: per-PR locks, re-read binding, shared purge lock, barrier check, NULL-only UPDATE, provenance repair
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
back, not recomputed, and **establishing it is atomic**, and it lives in the **one insert path** every PR event reaches, whichever producer made
it. That matters because the producers reach the store differently: the sweep writes directly, but `ship-train land`'s
`recordTrainLandings` is a hot-path, spool-only hook (`spoolOnlyDeps`, `scripts/lib/fleet/ledger-hook.mjs:94-98`
(origin/main 2026-12-02)) whose events reach the store later through `ledger flush` → `recordLedgerEvents`. So the
protocol goes into `insertLedgerEventsTx`, the transaction body factored out of `recordLedgerEvents`, and applies to
every event whose `session_ref` is `PR_SWEEP_SESSION_REF` and whose ref is `pr:<n>`. In that transaction:

1. takes `pg_advisory_xact_lock(hashtextextended('pr-binding:' || repo || '#' || n, 0))` for each PR in the batch, in
   ascending PR order (no lock-order deadlock), so two producers of the same PR serialise;
2. re-reads the binding under that lock: the `work_item_id` of any existing ledger row of this repo whose
   `session_ref = PR_SWEEP_SESSION_REF` and whose ref is `pr:<n>` (task `brief_ref` or outcome `ref`);
3. if one exists, rewrites the batch's events for that PR onto it; if the id the caller resolved differs, the PR is
   reported `conflict:binding-changed` with both ids, and nothing else changes (re-binding a PR means purging the old
   item, out of this plan's scope);
4. then the existing body: shared purge lock, barrier check, `ON CONFLICT DO NOTHING`.

The sweep calls `recordLedgerEvents` (through `submitLedgerEvent`) like any producer; `ledger flush` drains the train's
spooled events through the same function. There is no second entry point.

The second producer of a PR therefore always sees the first one's binding, whatever the metadata each observed. Tests run
two producers of one PR concurrently with different metadata on real Postgres, plus sweep-first, train-first and
footer-added-later.

**Lock order, everywhere**: per-PR binding locks (ascending PR number), then the shared purge lock. `insertLedgerEventsTx` and
`linkAuditRuns` both follow it, and a purge takes only the purge lock, so no cycle can form.

**After a purge the binding row is gone**, because a purge deletes the PR's ledger rows. So the barrier check for a PR
covers **both** candidate ids, the explicit one (if a footer or `wi-` ref is present now) and the derived one (always
computable from repo, number and `createdAt`): a barrier on either refuses the PR's events and links. What remains is a
purged PR whose footer is then changed to a **new**, never-purged id: that is treated as an explicit re-authorisation by
whoever edited the PR, and is stated as such. A PR-level tombstone that would refuse even that needs a new barrier scope
and a migration of `own_model_purge`; D-5 (§10) decided against it.

### 2.2 Events (structural only, #4 no hardcoding of content)

| Event | When | `event_id` | payload |
|---|---|---|---|
| `task` (`task_kind: 'chip'`, `brief_ref: 'pr:<n>'`) | PR opened | `prEventId(repo, n, 'task', createdAt)` | structural; `event_at` = `createdAt` |
| `task` (same payload) | each `ReopenedEvent` | `prEventId(repo, n, 'task', reopenedAt)` | `event_at` = the reopen time |
| `outcome` `abandoned` (`ref: 'pr:<n>'`) | each unmerged `ClosedEvent` | `prEventId(repo, n, 'abandoned', closedAt)` | `event_at` = that close time |
| `outcome` `merged` (`ref: 'pr:<n>'`, `merge_sha`) | PR merged | `prEventId(repo, n, 'merged', mergedAt)` | `event_at` = `mergedAt` |

`prEventId` is `uuidV5("pr-event:" + repo + "#" + n + ":" + kind + ":" + isoTime)`: one stable id per lifecycle
**transition**, so a second close after a reopen is a new row, and a re-sweep of the same transition collapses. The
transitions come from the PR's timeline (`timelineItems(first: 50, itemTypes: [CLOSED_EVENT, REOPENED_EVENT])` with
`totalCount` and `pageInfo`, fetched in the same GraphQL pages as the PR list). A PR whose transitions need more than one
page gets follow-up pages by cursor, up to `PR_TIMELINE_MAX_PAGES = 4` (200 transitions). Beyond that its history is
`lifecycle-incomplete`: the sweep writes only the opening task and, if the PR is merged, the merged outcome (both
known without the timeline), never a guessed close or reopen, and the PR is excluded from chip-launch judgement and
counted in the envelope. No PR title or body text is stored: every field is an
id, an enum, a `pr:` ref or a sha, so the events are `structural` and valid for every repo flag. `actor: 'system'`,
`coordinator: coordinatorFor(repo)`, and they are marked as derived through the existing session field, with no schema
change: the producer passes `session_id: 'pr-sweep'` at ingress, `prepare` hashes it into the persisted `session_ref`
(`sessionHandle`, `scripts/lib/ledger/prepare.mjs:56` (origin/main 2026-12-02); `PersistedEnvelope` only accepts
16-hex there, `schemas.mjs:141`), and every reader matches the exported constant `PR_SWEEP_SESSION_REF =
sessionHandle('pr-sweep')` from `work-item.mjs`, never the literal. §2.7 uses it to label the measurement a proxy, and a
unit test pins the constant to `prepare`'s output. Producers go through `submitLedgerEvent` / `prepare` (never a
hand-built persisted event), with `readPurgeGeneration` injected as `() => 0` for these events, which is exactly what the
fleet hook's `spoolOnlyDeps` already does.

**Lifecycle, with no new event kind.** A reopen is a new `task` row, and `readChipTasks` already pairs each task with an
outcome **at or after** it (`o.event_at >= t.event_at`, `capture-completeness-queries.mjs:60-69` (origin/main
2026-12-02)). So close → reopen reads as one completed start plus one open start, close → reopen → close as two completed
starts, and an eventual merge closes the last one: the existing reconciliation is right without change. Anything that
needs a PR's current state uses one helper, `currentOutcome(rows)`: the latest transition by `event_at`, where an open
task after the last outcome means open. A merged outcome then goes through the existing `sweep-reverts` observation
window, unchanged.

**No legacy rows to converge.** `own_model_ledger` holds 0 `outcome` rows (measured 2026-12-02, §1), so no train event
with a random id exists to deduplicate. The implementation re-runs that count before shipping Phase 1; a non-zero count
stops the phase and comes back as a decision, never a silent migration.

### 2.3 Audit linkage (P0's "work_item_id ≥ 95% of chip-run audits")

Linkage is computed per run from a **complete candidate set**, then written once. Each sweep loads this repo's code runs
created in the last 30 days that have no `work_item_id`, and two kinds of evidence:

- **sha → PRs, authoritative**: for each distinct `audited_sha` (else `commit_sha`), GitHub's own index of the PRs that
  contain that commit (`object(oid:) { ... on Commit { associatedPullRequests(first: 10) { totalCount nodes { number } } } }`,
  50 shas per GraphQL query). This answers from every PR the commit is in, however old, so no PR list cap or per-PR
  commit limit can hide a candidate. `totalCount` above 10 is treated as ambiguous, and a sha GitHub does not know
  (never pushed) yields no sha evidence. A sha candidate PR that is not in the 30-day list is then fetched by number
  (`pullRequest(number:)` aliases, 50 per query, the same fields and timeline as the list), so it gets events and a
  binding like any other PR before any run is linked to it; one that cannot be fetched leaves its runs `deferred`;
- **branch → PRs**: the PR list of §2.6, which is only used when it is complete (`partial:pr-list-truncated` turns
  branch evidence off for that sweep, so an omitted PR cannot lose a branch tie it would have made ambiguous).

`planAuditLinks` (pure) decides each run with this precedence:

1. the run already has a `work_item_id` (explicit, or linked earlier): **final**. It is not read again, so it is never
   rewritten and a competitor that appears later is not detected (residual, §8). Re-verifying derived links would need
   a column that tells them apart from explicit ones; nothing in P0 requires it;
2. **sha evidence**: the sha belongs to exactly one PR → that PR. This is what links the 241 detached-`HEAD` runs,
   whose branch says nothing. Two or more PRs → `ambiguous`, left NULL;
3. **branch evidence**: `branch` equals the head ref of PRs whose window `[createdAt − 14 d, closedAt or now]` contains
   the run's `created_at`. Exactly one → that PR; two or more → `ambiguous`, left NULL. There is no "latest PR wins".

Sha evidence outranks branch evidence because it names the audited content, and a head ref can be reused. Runs left
NULL (ambiguous, deferred) are reconsidered by every later sweep with the evidence as it then is. The planner outputs a
**PR number** per run, not a work-item id: the id is resolved at write time (below). The envelope reports counts by
basis (`sha`, `branch`), `ambiguous`, `deferred`, and `skipped.purged`.

`linkAuditRuns(links, {repoName})` takes `{runId, prNumber}` pairs, resolves the canonical repo id (`lookupRepoFlag`; an
unresolvable repo writes nothing and is `unavailable`) and writes in **one transaction**, in the §2.1 lock order: the
per-PR binding locks, then the shared purge lock, then the barriers read inside it (§2.5). Under those locks it re-reads
each PR's binding, the same read `recordLedgerEvents` uses; a PR with no binding (its events were refused or not yet
written) links nothing and its runs stay `deferred`. So the id written is always the one the ledger retains.

1. `UPDATE audit_runs SET work_item_id = $id WHERE id = $run AND repo_id = $repo AND work_item_id IS NULL`. A link whose run
   is not in `$repo` updates nothing and is reported `refused:foreign-repo`;
2. a repo-scoped provenance repair: `UPDATE llm_call_provenance p SET work_item_id = r.work_item_id FROM audit_runs r
   WHERE p.audit_run_id = r.id AND p.work_item_id IS NULL AND r.work_item_id IS NOT NULL AND r.repo_id = $repo AND NOT
   EXISTS (a barrier on r.work_item_id or on the repo)`.

The repair covers every linked run, including runs linked earlier and provenance rows that arrived after their run was
linked, so a late row is picked up on the next sweep (#13: rerunnable, NULL-only); the barrier clause means it never
creates a new link to a purged item, even though that item's existing run links survive (D-2).

### 2.4 Fleet land converges on the same event

`trainMergeEvents` uses `prEventId(repo, n, 'merged', mergedAt)`, `event_at` = GitHub's `mergedAt`, `session_id:
'pr-sweep'` and generation 0, and still only spools (the hook stays store-free). When `ledger flush` drains it,
`recordLedgerEvents` applies the per-PR binding under its lock, so the retained binding wins over the hook's own §2.1
resolution (it needs `createdAt` and `mergedAt`; `workItemOfPr` already calls `gh pr view` and adds both to its `--json` list). A PR landed by `ship-train` and later seen by the sweep is therefore **one** row on **one** work item, whichever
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

`linkAuditRuns` follows the same protocol for both of its UPDATEs (§2.3): in its transaction it takes the shared purge
lock, drops every planned link to a barriered item, and the provenance repair excludes barriered items and repos in its
own WHERE clause, so neither path can create a link to a purged item after the purge commits.

Existing links are not removed by a purge today: `own_model_purge` deletes ledger rows only and leaves
`audit_runs.work_item_id` / `llm_call_provenance.work_item_id` (ids, no content) in place. Whether a purge should also
clear them is a policy change to the purge function; D-2 (§10) decided against it.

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

**Budget, measured 2026-12-02** (`gh pr list --state all --search updated:>=…`, `gh api graphql`, and a store count of
distinct audited shas): CES had 252 PRs updated in 30 days (239 merged, 12 closed unmerged, 1 open, 0 reused head refs),
and one GraphQL page of 50 PRs with nested connections took 2.4 s. The busiest repo in the store had 922 distinct
audited shas in 30 days (CES 494), so the first sweep's sha lookups are at most 19 pages of 50; later sweeps look up only
the still-unlinked runs. Caps: `PR_SWEEP_MAX_PRS = 400` (8 pages) and `PR_SWEEP_MAX_SHA_PAGES = 20` per run, about
70 s at worst, inside the maintenance check timeout. Hitting a cap is reported, never hidden: more PRs than the cap →
`partial:pr-list-truncated` (events for the PRs read are still written; branch evidence is off, §2.3); more shas than
the cap → the rest are `deferred` and stay NULL for the next sweep (newest runs first). A GraphQL rate-limit or 5xx is
retried once, then the check is `unavailable` for that run (the failed page writes nothing; earlier pages' writes stand,
being idempotent).

**Cadence (D-3, decided).** Two triggers, never every push. (1) The weekly maintenance run (`maintenance-checks.mjs` has
no per-check cadence). (2) `capture-completeness report` runs the sweep for the current repo **before** it reads, so the
report a human looks at is fresh; `--no-sweep` skips it (offline use, or a read that must not write). A sweep failure
inside `report` does not abort the report: the sweep's status (`unavailable`, `partial:*`) is printed beside the
groups, and §2.7 still bounds the linkage measurement by the last successful sweep.

**Account per repo (D-4).** Storyline is opted in (`AUDIT_LOOP_WEEKLY_MAINTENANCE=1` in its `.env`, a Louis action, §10).
Its sweep only works because the sweep chooses the GitHub account per repo (the account that can see that repo's
remote), which #578 adds; with no account able to see the repo the check is `unavailable`, never a pass.

### 2.7 Reconciliation reads what now exists

- **Chip launch is a proxy here, and is labelled one.** A PR-derived task is a record that a PR exists, not an observed
  chip start, and its outcome comes from the same PR, so a repo whose tasks are all derived cannot show a chip-launch
  gap. `reconcileChipLaunch` splits starts by source (`session_ref = PR_SWEEP_SESSION_REF` vs minted) and a group whose starts
  are all derived is `proxy:pr-derived`, never `ok`. Minted starts keep today's verdicts. **D-1 (decided)**: P0's Go
  criteria do not include chip launch or fleet land at all, since a proxy built from the same PR cannot show a gap; P1
  requires measured starts (`own-model-full-capture.md` §9, amended in this PR). The `proxy:pr-derived` label stays
  as the reported status.
- **Fleet land** likewise reports merges by source (`session_ref`), so a PR merge count is never read as a measured
  landing start.
- **New `audit-linkage` group** in `capture:completeness`: eligible runs are this window's code runs that are older than
  2 days (time for a PR to open) **and** created before that repo's last sweep (the latest `ingested_at` of its
  `session_ref = PR_SWEEP_SESSION_REF` rows, a lower bound, since a sweep that inserts nothing new does not move it). Of those,
  how many carry `work_item_id`. The verdict is `ok` at ≥ 95% (the P0 number); `unmeasured:no-sweep` when the repo has
  never been swept; `unmeasured` with 0 eligible runs; otherwise `partial:unlinked`, with the count and the top
  unlinked branches. Runs on the default branch are excluded (no PR names them).

## 6. Sustainability Notes

- **Assumption: every chip ends in a PR.** Chips that never open one stay invisible: no start, nothing to reconcile.
  This is stated in the report (§2.7, proxy label), never read as zero loss. If the app ever exposes a session-start hook
  with the branch, a minted `task` from it would make chip launch measured rather than a proxy; the seam is
  `recordLedgerEvents` (a minted id bound before the PR opens is found and reused).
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
| `scripts/lib/ledger/work-item.mjs` | modify | `derivePrWorkItemId(repo, n, createdAtMs)`, `prEventId(repo, n, kind, isoTime)`, `PR_SWEEP_SESSION_REF` | one encoder, deterministic ids (#5, #13) |
| `scripts/lib/ledger/pr-sweep.mjs` | create | `planPrEvents(prs, {repoName})`, `planAuditLinks(prs, shaPrs, runs)`, `currentOutcome(rows)` (pure); `sweepPrs({cwd, deps})` with the gh GraphQL adapters | sibling of `sweep.mjs`; injectable gh/store deps (#11) |
| `scripts/lib/store/own-model-ledger.mjs` | modify | `insertLedgerEventsTx` factored out of `recordLedgerEvents`, applying the per-PR lock, binding re-read and barrier on explicit and derived ids to PR events; `readPrBindingTx` shared with the linkage writer | atomic durable binding §2.1, one insert path |
| `scripts/lib/store/work-item-linkage.mjs` | create | `readLinkableRuns({repoName, sinceMs})`, `linkAuditRuns(links, {repoName})` on `{runId, prNumber}` pairs: per-PR locks + binding re-read, repo-scoped, purge-locked, NULL-only, barrier-aware provenance repair, counts | §2.3, §2.5 |
| `scripts/lib/audit-store-writers.mjs` | modify | register `linkAuditRuns` | AGENTS.md store-write rule |
| `scripts/lib/cross-skill/commands/ledger.mjs` | modify | verb `sweep-prs` (`--dry-run` prints the plan, writes nothing), reaching the store only through `ctx.deps` | the one writer surface for the ledger |
| `scripts/lib/cross-skill/store-port.mjs` | modify | compose `../store/work-item-linkage.mjs` into `STORE_PORT` (own-model-ledger's new exports arrive through its existing `* as` import) | `ledger.mjs` sees the store only through the port |
| `scripts/lib/cross-skill/registry.mjs` | modify | add `sweep-prs` to the verb list | registry is the CLI contract |
| `scripts/lib/fleet/ledger-hook.mjs` | modify | `trainMergeEvents` builds its merged event with `prEventId`, `derivePrWorkItemId`, `session_id: 'pr-sweep'` and `mergedAt`, still spool-only (generation 0 via `spoolOnlyDeps`); `workItemOfPr` asks for `createdAt` and `mergedAt` | §2.4 one row per merge |
| `scripts/maintenance-checks.mjs` | modify | `ledger-pr-sweep` check | §2.6 |
| `scripts/capture-completeness.mjs` | modify | `report` runs the sweep for the current repo first; `--no-sweep` skips it; sweep status printed beside the groups | §2.6, D-3 |
| `tests/capture-completeness.test.mjs` | modify | `report` sweeps first, `--no-sweep` does not, a failed sweep still reports | D-3 |
| `scripts/lib/store/capture-completeness-queries.mjs` | modify | `readAuditLinkage({days, repo})`; `session_ref` in `readChipTasks` / `readFleetMerges` | §2.7 |
| `scripts/lib/capture/completeness.mjs` | modify | `reconcileAuditLinkage(rows)`; proxy split in `reconcileChipLaunch` / `reconcileFleetLand` | §2.7 |
| `scripts/lib/capture/report.mjs` | modify | render `audit-linkage` and the proxy labels | §2.7 |
| `skills/fleet/references/decision-ledger.md` | modify | the sweep is the default producer and `mint` is optional | prose matches the code (then `npm run skills:regenerate`) |
| `docs/runbooks/local-maintenance-checks.md` | modify | `ledger-pr-sweep` row | runbook table |
| `tests/ledger-pr-sweep.test.mjs` | create | ids, binding, lifecycle, planner, linkage precedence, budget/truncation, CLI envelope | Tier 3 seam tests |
| `tests/ledger-pr-sweep.db.test.mjs` | create | real-Postgres cases (§9) | DB behaviour the pure tests cannot see |
| `scripts/db-test-container.mjs` | modify | enrol `tests/ledger-pr-sweep.db.test.mjs` in its `*_SUITE_FILES` | two-edit rule |
| `.github/workflows/postgres-parity.yml` | modify | enrol the same suite in the runner step, and add `tests/ledger-pr-sweep.db.test.mjs` and `scripts/lib/ledger/**` to both `paths:` filters (`scripts/lib/store/**` is already there) | two-edit rule; a change confined to the suite or the ledger must trigger the job |
| `tests/relocation-guard.test.mjs` | modify | import tests for `pr-sweep.mjs` and `work-item-linkage.mjs` | relocation contract (library modules) |
| `tests/capture-completeness.test.mjs` | modify | audit-linkage verdicts, proxy labels | |
| `tests/own-model-ledger.test.mjs` | modify | train merge and sweep collapse to one `event_id` on one work item, both orders | |
| `tests/maintenance-checks.test.mjs` | modify | the new check's entry and `unavailable` without `gh` | |

No new CLI entry point: `sweep-prs` is a verb of `cross-skill.mjs`, which is already in `CLI_SMOKE_SET`.

### 7b. Implementation Phases

**Phase 1 — Deterministic ids, atomic binding, events**: `derivePrWorkItemId`, `prEventId`, the PR binding inside
`insertLedgerEventsTx` (factored out of `recordLedgerEvents`), the pure `planPrEvents` and `currentOutcome`, and `trainMergeEvents` moved onto
the same ids and binding. Starts by re-counting
legacy `outcome` rows (§2.2). Files: `scripts/lib/ledger/work-item.mjs` (modify),
`scripts/lib/ledger/pr-sweep.mjs` (create), `scripts/lib/store/own-model-ledger.mjs` (modify),
`scripts/lib/fleet/ledger-hook.mjs` (modify), `tests/ledger-pr-sweep.test.mjs` (create),
`tests/own-model-ledger.test.mjs` (modify), `tests/relocation-guard.test.mjs` (modify),
`tests/ledger-pr-sweep.db.test.mjs` (create), `scripts/db-test-container.mjs` (modify),
`.github/workflows/postgres-parity.yml` (modify).

**Phase 2 — Sweep execution**: `sweepPrs` with gh/store deps, the 30-day window, timeline (with nested pagination), sha and by-number GraphQL adapters, the budget and cap reporting,
the `sweep-prs` verb with `--dry-run`. Files: `scripts/lib/ledger/pr-sweep.mjs` (modify),
`scripts/lib/cross-skill/commands/ledger.mjs` (modify), `scripts/lib/cross-skill/registry.mjs` (modify),
`scripts/lib/cross-skill/store-port.mjs` (modify), `tests/ledger-pr-sweep.test.mjs` (modify).

**Phase 3 — Audit linkage writer**: `planAuditLinks`, `readLinkableRuns`, `linkAuditRuns` (purge-locked, NULL-only,
provenance repair), writer registration, the DB suite. Files: `scripts/lib/store/work-item-linkage.mjs` (create),
`scripts/lib/audit-store-writers.mjs` (modify), `scripts/lib/ledger/pr-sweep.mjs` (modify),
`tests/ledger-pr-sweep.test.mjs` (modify), `tests/ledger-pr-sweep.db.test.mjs` (modify),
`tests/relocation-guard.test.mjs` (modify).

**Phase 4 — Measurement and scheduling**: `audit-linkage` reconciliation, proxy labels, report, the `ledger-pr-sweep`
maintenance check, playbook and runbook prose. Files: `scripts/lib/store/capture-completeness-queries.mjs` (modify),
`scripts/lib/capture/completeness.mjs` (modify), `scripts/lib/capture/report.mjs` (modify),
`scripts/maintenance-checks.mjs` (modify), `scripts/capture-completeness.mjs` (modify), `skills/fleet/references/decision-ledger.md` (modify),
`docs/runbooks/local-maintenance-checks.md` (modify), `tests/capture-completeness.test.mjs` (modify),
`tests/maintenance-checks.test.mjs` (modify).

**Close-out (not a phase)**: `npm run skills:regenerate`; `npm run guards:preflight`; run `ledger sweep-prs --dry-run`
once in CES and read the plan, then live, and read `capture:completeness --days 7`.

## 8. Risk & Trade-off Register

- **Coverage is PR-bounded, and chip launch is a proxy.** A chip without a PR is invisible, and a derived start cannot
  show a gap. Both are labelled in the report (§2.7), never read as a pass, and neither is a P0 Go criterion (D-1);
  measured starts are a P1 Go condition.
- **Binding drift** (footer added later, renamed ref, two concurrent producers) → the first written binding wins under a
  per-PR advisory lock; a disagreement is `conflict:binding-changed`, reported, never rewritten (§2.1).
- **Branch reuse / shared commits** → sha evidence from GitHub's own commit→PR index outranks branch evidence; a run
  with two candidates stays NULL as `ambiguous`; a truncated PR list disables branch evidence. **Residual**: a run linked
  once is final, so a competing PR that appears later is not detected (§2.3).
- **Purged PR re-bound by a new footer** → accepted as an explicit re-authorisation; no PR-level tombstone (D-5).
- **Very long PR timelines** → beyond 4 pages the PR is `lifecycle-incomplete` and excluded from chip-launch judgement
  (§2.2).
- **Purge races** → refused atomically at the write, under the existing shared purge lock, for events and links alike
  (§2.5). Existing links survive a purge (D-2).
- **gh cost and rate limits** → measured budget, hard caps, caps reported (`partial:pr-list-truncated`, `deferred`), one
  retry then `unavailable` (§2.6).
- **Backfill writes to `audit_runs`**: NULL-only, repo-scoped, one transaction, and reversible (the derived id is
  recomputable). It never touches a row that already has an id.
- **Storyline's opt-in is a Louis action** (D-4): until `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` is in its `.env` it is swept
  only when `capture-completeness report` runs there; a repo no configured GitHub account can see is `unavailable`.
- Deferred: real-time capture (a webhook); session-start tasks without a PR; history older than 30 days.

## 9. Testing Strategy

- **Unit (pure)**: `derivePrWorkItemId` is a valid UUIDv7, deterministic, and differs per repo and per PR; an explicit
  footer or `wi-` id wins on first observation; `planPrEvents` maps open → task, merged → task + merged, closed →
  task + abandoned; every payload validates against `PersistedPayload.structural`; ids are stable across two calls.
- **Train path**: a train merge spooled with one resolved id and drained by `ledger flush` after the sweep bound the PR to
  another lands on the sweep's id (DB); the spooled event's `session_ref` equals `PR_SWEEP_SESSION_REF`.
- **Binding**: an existing binding wins over a footer added later (`conflict:binding-changed`, nothing emitted for the
  new id); sweep-first and train-first both end on one work item and one merged `event_id`.
- **Lifecycle**: close → reopen → merge yields task, abandoned, task, merged (four distinct ids) and reads as two
  completed starts; close → reopen leaves one open start; close → reopen → close yields two `abandoned` rows with
  different ids; a re-sweep of any of them inserts nothing; `currentOutcome` agrees in each case.
- **Linkage**: sha evidence links a detached run, including to a PR older than the 30-day list (the sha lookup is
  authoritative); branch match inside the window links, outside it does not; a sha in two PRs, or a reused branch with
  overlapping windows, stays NULL as `ambiguous`; `totalCount` > 10 is ambiguous; a run already linked is never read or
  changed; an older sha-candidate PR with an explicit footer and no binding is fetched, bound to its footer id, and the
  run linked to that id; the same result whatever order the PRs arrive in.
- **Timeline**: transitions spanning several timeline pages are all emitted; more than `PR_TIMELINE_MAX_PAGES` →
  `lifecycle-incomplete`, only the opening task and merge are written, and the PR is excluded from chip-launch.
- **Budget**: more PRs than `PR_SWEEP_MAX_PRS` → `partial:pr-list-truncated` and no branch-only links that sweep; more
  shas than the page cap → `deferred`, linked on a later sweep; a rate-limited page → one retry, then `unavailable`.
- **DB-gated** (`tests/ledger-pr-sweep.db.test.mjs`, real Postgres, enrolled in both lists):
  - repo isolation: `linkAuditRuns` called directly with a run id of repo B, under repo A, updates nothing and reports
    `refused:foreign-repo`; the provenance repair never touches repo B;
  - concurrent binding: two `recordLedgerEvents` calls for one PR with different resolved ids, run concurrently, end with
    every row of that PR on one work item and one `conflict:binding-changed`; a `linkAuditRuns` racing them links the
    run to that same retained id;
  - purge then metadata change: purge a PR's derived item, add a footer naming the old derived id or keep none → the
    next sweep writes nothing for that PR (barrier on the derived id holds);
  - repeated sweeps insert nothing new and change no row;
  - NULL-only: a run with an explicit id is untouched;
  - provenance repair: a provenance row inserted after its run was linked gets the id on the next sweep;
  - transaction failure: an error mid-`linkAuditRuns` leaves no run half-linked;
  - **purge race (Tier 3, security)**: a purge committed between planning and write → the events are refused
    (`purged-scope`) and the links dropped; two sweeps after a purge insert nothing; with the `purge_generation: 0` stamp
    replaced by the current generation, the test fails (negative control); an already-linked run whose item is then
    purged, plus a provenance row inserted after the purge → the repair leaves that row NULL.
- **Proof plan** (`references/proof-oracle.md`):

  | Behaviour | Oracle | Pass condition | Evidence |
  |---|---|---|---|
  | chip-launch becomes reportable (not a P0 Go row, D-1) | `capture:completeness --days 7` after one sweep | chip-launch status `proxy:pr-derived` (or a measured verdict for minted starts), not `unmeasured:zero-starts` | report line, `measured` |
  | fleet-land becomes measurable | same | merges > 0, split by source | report line |
  | audit linkage | `audit-linkage` group | ≥ 95% of eligible runs, or a named shortfall | report line plus top unlinked branches |
  | purge holds | DB purge-race test, and its negative control | passes; the control fails | test output |
  | one row per lifecycle transition | `SELECT repo_name, kind, payload->>'ref', coalesce(payload->>'kind', 'task'), event_at, count(*) FROM own_model_ledger WHERE session_ref = PR_SWEEP_SESSION_REF GROUP BY 1,2,3,4,5 HAVING count(*) > 1` | 0 rows (a repeated close is two rows with different `event_at`, so it does not appear) | query output, plus the close → reopen → close test |

## 10. Decisions (Louis, 2026-12-03)

Decided by Louis on 2026-12-03 ("Yes, apply them", relayed by the CES coordinator). Three change the default the build
was given; the build follows the decisions below.

- **D-1 — PR-derived chip launch and fleet land as P0 proxies? CHANGED: no, and they leave P0.** A proxy built from the
  same PR cannot show a gap, so chip launch and fleet land are removed from P0's Go criteria, and P1 requires measured
  starts. `own-model-full-capture.md` §9 is amended in this PR to match. `proxy:pr-derived` stays the reported label.
- **D-2 — Does a purge clear `audit_runs.work_item_id` / `llm_call_provenance.work_item_id`? KEPT: no.** Ids stay,
  ledger rows go; new links to a purged item are refused (§2.5).
- **D-3 — Sweep cadence. CHANGED: weekly, plus a sweep first in `capture-completeness report`**, skippable with
  `--no-sweep` (§2.6). Not on every push.
- **D-4 — Storyline. CHANGED: opted in.** Depends on the sweep choosing the GitHub account per repo, added by #578.
  **Louis action**: set `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` in storyline's `.env` (not done by any session).
- **D-5 — PR-level purge tombstone? KEPT: no.** A purge's barrier covers the PR's explicit and derived ids; a later footer
  naming a brand-new id is treated as an explicit re-authorisation.

## 11. Execution Clustering

- **Cluster A** — Phases 1–2 — fix-gate: yes
  - Coupling: the deterministic ids, the atomic binding in `recordLedgerEvents` and the `purge_generation: 0` stamp are one
    contract that both producers submit through. The sweep cannot be audited apart from the ids and binding it writes.
- **Cluster B** — Phases 3–4 — fix-gate: final
  - Coupling: the linkage writer produces exactly what the `audit-linkage` reconciliation measures, and the proxy labels
    read the `session_ref` the events carry. Auditing them together lets the wiring pass see each write and its reader.
- **Final gate**: the consolidated Gemini review over the union diff.

## 12. Audit trail

- `/audit-plan` GPT rounds (2026-12-02): R1 SIGNIFICANT_GAPS H7 M2, R2 NEEDS_REVISION H4 M1, R3 NEEDS_REVISION H5 M1. Every
  finding was accepted and folded in (acceptance 100% each round); no finding was dismissed or deferred. Stopped at the
  default 3-round cap: each round tightened the previous one's design (atomicity, purge identity, pagination) without
  reopening a settled point, so the remaining verification moves to the code audit of each cluster.
- Gemini final gate round 1 (`gemini-4-argon`): CONCERNS, gate `blocked` (2 blocking, 1 debt). G1 a literal
  `session_ref` the persisted schema rejects, G2 the train hook is spool-only so the binding had to live in the one insert
  path `ledger flush` also uses, G3 the parity workflow's `paths:` filters and the store-port wiring. All three verified
  against the code and fixed; re-run as round 2.
- Gemini final gate round 2: APPROVE, gate `approve` (0 blocking, 0 debt). Gate closed.
