---
summary: Step 3C detail - state schema, living record, rationale.
---

# Clustered execution — detail behind Step 3C

`SKILL.md` keeps the loop and the commands; the classification table and gate
rules are in `cluster-gates.md`. This file holds the state-record schema and the
measurements and rationale behind the rules, moved verbatim.

## Cluster execution state — schema

Durable, gitignored, lock-guarded (`withFileLock` for read-modify-write,
atomic temp+rename; lock-acquire failure → stop, no racy overwrite).
Schema: `{ schemaVersion:1, repoId, entries: { <canonicalPlanPath>: {
clusters: { <clusterId>: <record> } } } }` — the path maps to a
**collection** of cluster records (not the §11 content hash, so amending
the plan never orphans cleared clusters). Per-cluster record: `{ clusterId,
gateStatus: pending|audited|gate-clear|stale, scopeHash (this cluster's §11
declaration + derivedScope), auditedBaselineRef, derivedScope:[…tagged
paths…], auditedFileHashes:{path:sha256 over all derivedScope paths},
lastAuditRound, lastUpdated }`. A `gate-clear` cluster flips to **`stale`**
if any `derivedScope` hash changes OR its `scopeHash` changes; amending one
cluster updates/invalidates only that cluster's record.

## Optional author-tier observation

- **Optional author-tier observation**: if the cluster carries an advisory `author-tier:` hint (§11 grammar), you MAY export `AUDIT_AUTHOR_TIER_HINT=<concrete model id or logical tier>` before invoking `/audit-code` so the audit's observation-only recorder captures actual-vs-suggested tier. This **does NOT change which model runs** — it is pure telemetry (`docs/plans/model-tier-observation.md`). Prefer a concrete model id (e.g. `claude-sonnet-5-6`) so the ladder partition key populates.

## Why `--files`, and only `--files`, scopes the audit

> Passing the derived scope as `--changed` and
> expecting it to scope is the defect this recipe was rewritten to fix —
> measured 2026-08-13, a per-cluster audit declaring 11 files audited **52**,
> because `--scope=diff` recomputed from a working tree shared with another
> session, and 26 of 31 findings were about code the cluster never touched.
> Don't hand-compute the change set or hand-apply the admission rules here:
> `cycle-cluster-scope.mjs` does that in code, because parsing NUL-delimited
> git output and applying `isAuditInfraFile` are not things to do in prose.

## Two sets, two purposes

**Two sets, two purposes** — conflating them is unsatisfiable. The
*reconciliation set* includes deletes and both rename operands (that is how an
edit leaving the cluster is detected); the *allowlist* is that set filtered to
paths on disk (the audit's admission policy rejects off-disk paths, so
including them guarantees a shortfall) AND to paths that changed since the
cluster's base. The script returns both and never mixes them.

**Declared but unchanged is not audited.** Until 2026-11-15 the allowlist was
the declared scope filtered only to on-disk paths, so every declared file the
cluster never touched was audited whole. Measured in ai-organiser's autonomous
run: 52 files, $4.00 of the run's $4.15 spent on round 1, and 27 of 33 findings
dismissed as pre-existing. An unchanged file has no diff to judge, so auditing
it is `--scope=full` under another name; `/audit-code --scope=diff` audits only
changed files, and the cluster audit now does the same. Those paths come back
as `unchangedDeclared`. A non-empty list is information, not an error: either
the plan over-declared, or a planned edit was not made. Check which before
calling the cluster done.

A deletion-only cluster has an empty allowlist and reports
`emptyAllowlist: true`. That is correct, because there is no code to read.
Route it to the consolidated Gemini gate over the union diff, where the
deletion IS visible. Do not record a vacuous per-cluster pass.

## 3a — why `clusterStartRef` is validated on use

A concurrent session can amend, rebase or check out between
capture and audit — HEAD moved six times in one session here — and a base
that has left this history yields a silently WRONG envelope rather than an
error.
This is the first of two layers: `/audit-code`'s own resolver refuses the
same base (`not-an-ancestor`, hard fail), which is where the exit code is.

## 4a — the measurement behind in-cluster scoring

`/audit-code` grades the cluster's *diff* against the *whole plan*, so a later cluster's not-yet-written file comes back as `[Structure] Missing planned file` — **HIGH**. Measured 2026-08-08 (`gate-honesty-adjudicated-defects.md` §11.1): a cluster's total HIGH went 6 → 5 → 3 while its in-cluster HIGH went 2 → 2 → **0**; at that point its own work was clean and the gate would have refused *forever*, on two files belonging to clusters correctly not yet implemented. A gate that cannot be satisfied by doing the work correctly is the cried-wolf shape that earns `--no-verify`.

## Why the broadest test suite

Unit isolation structurally *cannot* catch the failure modes a delete/refactor cluster introduces: a stale `vi.mock`/`jest.mock` of a now-deleted module path only errors when something actually resolves it (i.e. in integration), and cross-module integration breaks are invisible to per-module unit suites.

**Exception — a fleet repo with `fullSuite: "train"`.** When `fleet next` says the repo's `.fleet.json` sets `fullSuite: "train"`, the cluster boundary runs the targeted and affected-file tests plus the required gates, never the full suite and never the heavy slot: `fleet land` builds every ready branch into one candidate and runs the full suite there once (fleet participant rule 4a). Write `full suite deferred to the train (fullSuite: train)` in the plan's test log, so the deferral is on record where the cluster's evidence is.

## 4.5 — what `finalize-outcomes` captures

This deterministically captures `adjudication_outcome` + `audit_runs.labeled` + the `needs_triage` reconciliation for any finding the ledger omitted — replacing the model-remembered `/audit-code` Step 3.5b for the autonomous path. The `run-id` is the audit's `_cloudRunId` (written on the `--out` JSON; stable across rounds because `audit-loop.mjs`/the audit threads one unified id).

## 3C.2 — why round 2 needs the rebuilt transcript

Skipping this
rebuild is what makes round 2 blind to round 1's deliberation: a `--out
…-v2.json` built from only the (unchanged) per-cluster round results, with no
`--summary`, gives Gemini nothing that distinguishes "never addressed" from
"addressed with cited evidence you already saw," and it re-raises the
identical finding round 2. `--summary` is the existing mechanism Step 7.1
already uses for this — carry it forward here rather than inventing a second
one.

## 3C.2 — why one `--ledger` per cluster

Clustered execution produces
one ledger PER CLUSTER (each cluster's own `/audit-code` invocation writes its
own `.audit/$CLUSTER_SID-ledger.json`); passing only one silently drops every
other cluster's resolutions from the `claude_resolutions` trail the reviewer
sees.

## Living record at cluster boundaries

`resume` is **read-only/idempotent**. `scaffold` and the checkpoint commits are **side-effecting**: after a compaction, never re-run or skip on
inference; if this session's own output does not show it completed, stop and report.

The plan file is the record a fresh session resumes from; `.audit/` state belongs to one
worktree. A commit cannot carry its own sha, so the record is written in **separate boundary
commits** that touch only the plan file:

A plan with no §11 block is one unit: call it Cluster `1`, and end with `next: close-out`.

1. **Before Cluster 1** run `node scripts/plan-record.mjs scaffold --plan "$PLAN"` and commit
   the plan as `plan: scaffold living record` (tick a Progress item if the sections already
   exist, so there is something to commit) with
   `**Stopping point**: started; next: Cluster <first>`. Capture `clusterStartRef` after it.
2. **After each cluster's gate clears** (step 4.5), with the cluster's work committed at
   `CLUSTER_SHA`: edit only the plan (tick Progress; write
   `**Stopping point**: Cluster <ID> gate-clear at <CLUSTER_SHA>; next: Cluster <next>`, or
   `next: close-out` after the last; append
   the cluster's Surprises, Decisions and an Outcomes line) and commit it as
   `plan: checkpoint cluster <ID>`. The next `clusterStartRef` is captured after it, so the
   plan edit lies in no cluster's audit range.
3. **Resume** (`--cluster`, `--authorize-stale-reaudit`): run
   `node scripts/plan-record.mjs resume --plan "$PLAN"` first and read Progress and the Decision
   Log. Cluster state in `.audit/` wins where it exists. Without it, `nextBaselineRef` is the
   `--baseline-ref`: the last verified boundary commit, so everything after it is un-gated and
   is audited again, including a cluster that cleared but never got its checkpoint. A
   checkpoint is a claim, not proof: without `.audit/` state, run one gate over
   `scaffoldRef`..HEAD (every earlier cluster's work) before building further. A non-zero
   exit (a boundary commit that fails verification) stops the run: print both records, never
   guess a baseline.
