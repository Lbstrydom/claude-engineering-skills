# Plan: Consumer merge train (`ci-merge --train`)
- **Date**: 2026-12-05
- **Status**: Complete (#597, host-busy follow-up #602)
- **Author**: Claude + Louis
- **Scope**: backend (a synced CLI and its library, skill prose; no UI). Stack: `js-ts`.
- **Target domain(s)**: `scripts`, `shared-lib`, `skills-content`, `tests`
- ⚠ **Cross-domain work** — the CLI (`scripts`) gains a train mode over its library (`shared-lib`); the doc
  (`skills-content`) and tests follow. The CLI already imports `lib/fleet/*` (`gh-account.mjs`), and
  `scripts/sync-pr.mjs` already calls the lease the same way, so no new edge kind is introduced.

## 1. Context Summary

**Problem.** `ship-train` / `/ship-checked --train` is source-repo-gated (`skills/ship-checked/references/train-mode.md:7`
(cd18296f)): it classifies PRs against the sync closure and publishes through the source repo's sync tools. So every
consumer hand-rolls a serial merge loop. On 2026-12-05 WCA ran several `update-branch` watchers in parallel: each
update re-ran CI for every other PR (N² CI runs) on a machine already out of memory (Win32 1455, 140-180 node
processes). Separately, the 2026-12-04 CES train failed twice: `fleet land` refused because a stale local `main` and a
PR behind `main` disagreed, and `tests/anthropic-thinking-block-reads.test.mjs` threw ENOENT in the clean pre-push
sandbox because it `mkdtemp`s under the gitignored `.audit/`.

**What exists (read at cd18296f).** `scripts/ci-merge.mjs` is already synced to every consumer
(`scripts/lib/sync-entry-lists.mjs:28`) and already does most of a train for ONE PR:

- `processPr` (`scripts/lib/ci-merge.mjs:106`) waits for every check on the exact head, refuses red / UNSTABLE-
  unexplained / no-checks, merges with `gh pr merge --squash --match-head-commit <head>` (`:237`), never `--auto`.
- On `mergeStateStatus === 'BEHIND'` (`:219`) it runs `gh pr update-branch`, then verifies the new head is its own
  update (`isOwnUpdate`, `:258`: a two-parent commit with the old head as a parent) and re-waits CI on it.
- `--head <sha>` pins one PR to the pushed commit (`:139`, `head-mismatch`), but only for a single `--pr`
  (`scripts/ci-merge.mjs:80`).
- `runQueue` (`:299`) is serial but in merge mode **stops** at the first PR that does not merge (rest
  `not-attempted`).

**Code Trace.** `scripts/ci-merge.mjs:main` (`:116`) → `buildOptions` (`:74`) → `runQueue`
(`scripts/lib/ci-merge.mjs:299`) → `processPr` (`:106`) → `readView` (`gh pr view --json …`, `:79`) → … →
`d.gh(['pr','merge', …, '--squash','--match-head-commit', head])` (`:237`). Lease precedent:
`scripts/sync-pr.mjs:runLeased` (`:175`) → `runUnderLease` (`scripts/lib/fleet/lease-run.mjs:224`) with
`kind: 'gate'`, `inheritedToken`, `queueOnRefusal`, `endTurn`. `fleet lease run` (`scripts/lib/fleet/lease-cmd.mjs:170`)
shows the CLI wiring (`launcherWatch` when waiting, `FLEET_LEASE_RUN_TOKEN` inheritance, `--ci` marker refusal).
Red-ever rule precedent: `scripts/lib/ci-verdict.mjs` (`FAILED_CONCLUSIONS` = failure, timed_out, startup_failure;
"a rerun may diagnose, never clear"), which is bound to CES's one full-suite workflow path and so cannot serve a
consumer's arbitrary check set.

**Gaps against the requirement.**

| Requirement | Today |
|---|---|
| Pinned to the AUDITED head per PR | `--head` only for one PR |
| Skip a red / moved PR, continue | queue stops at the first failure |
| A rerun never clears a red head | rollup reads the LATEST attempt only: a green rerun reads green |
| Update when behind, without assuming the ruleset requires it | only on `mergeStateStatus === 'BEHIND'`, which GitHub reports only when the base requires up-to-date branches; WCA turned that off, so a behind PR reads CLEAN and would merge untested against the new base |
| Never depend on local `main` | true already (all state is GitHub's) — needs to be stated and kept |
| Hold the machine lease | none |

**Neighbourhood considered.** `processPr` (`scripts/lib/ci-merge.mjs`) banded **precedent**
(`above-floor-cluster`): this is the code to extend, not to sibling. `runQueue`, `main` banded `review`. Decision:
**extend** `processPr`/`runQueue` behind options; a second merge loop would be the duplicate the band warns about.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant C as coordinator
  participant CLI as scripts/ci-merge.mjs --train
  participant L as runUnderLease (fleet lease)
  participant Q as runQueue (continueOnFail)
  participant P as processPr (train opts)
  participant GH as GitHub (gh)
  C->>CLI: --train --merge --pr 12@a1b2,13@c3d4
  CLI->>L: acquire (kind gate, priority high, wait)
  L-->>CLI: granted (or not-granted -> exit 3, nothing touched)
  CLI->>Q: PRs in order
  loop one PR at a time
    Q->>P: pin = audited head
    P->>GH: pr view (head == pin? else skip head-mismatch)
    P->>GH: wait every check on head
    P->>GH: check-runs?filter=all on audited head + current head (ever red? skip failed-then-rerun)
    P->>GH: compare base...head behind_by (> 0 -> update-branch, verify own update, re-wait)
    P->>GH: pr merge --squash --match-head-commit head
    P-->>Q: merged | failed | refused (skipped) | timeout
  end
  CLI->>L: release (end turn)
  CLI-->>C: envelope + report (merged / skipped with reason)
```

### Key decisions

1. **Train = `ci-merge --train`, not an unlocked `ship-train`** (#1 DRY, #5 SSOT). `ci-merge` is already the synced
   merge primitive; `ship-train` stays source-gated for the provenance/sync half it owns (train-mode.md §"Kept
   source-repo-gated", 2026-11-16). `--train` implies `--merge` semantics and REQUIRES a pin per PR.
2. **Per-PR pins `--pr <n>@<sha>`** (#13 validation). Parsed in `buildOptions`; `--train` refuses a PR without a pin
   (argv error, exit 2), refuses `--follow-head` (a train never follows a foreign push), and requires every pin to be a
   **full 40-hex object id**, lower-cased and compared **exactly** with GitHub's `headRefOid` (an abbreviated pin is
   an argv error in train mode: a prefix can be ambiguous). A PR named twice is an argv error. `--head` stays the
   single-PR form; combining both is an argv error. The train never merges a head that is neither the pin nor a
   verified update of it (decision 2a).
2a. **Own-update attribution, tightened for trains** (#13). Today `isOwnUpdate` accepts any commit with ≥2 parents one
   of which is the old head — ancestry, not attribution. In train mode the new head must have parents EXACTLY
   `[oldHead, B]` with `B` contained in the base branch (`compare B...<base>` is `identical` or `ahead`), i.e. the
   shape `update-branch` makes. A foreign merge of another branch, or a push on top, is refused `head-moved`.
   Residual, documented: a hand-crafted merge with exactly those parents pushed inside the seconds between our
   update and our read (needs write access); `--match-head-commit` still binds the merge to the head we waited on.
3. **Skip and continue** (#15 error handling). `runQueue(refs, {continueOnFail: true})` processes every PR; a PR
   that is `failed`/`refused`/`timeout` is reported with its reason and the next PR proceeds. Safe because each
   PR is judged against the destination as it is AFTER the previous merge (decision 5), never against a plan made
   up front. Exit codes follow the Results and exit precedence table below (a merged-unverified PR also exits 1).
4. **Ever-red oracle over BOTH check sources** (#5, #16). New pure `classifyAttempts(runs, statuses, allow)` + I/O
   `readAllAttempts(repo, sha, d)`, reading two histories, each with `gh api --paginate`:
   - check runs: `repos/<r>/commits/<sha>/check-runs?filter=all&per_page=100` (every attempt, not only the latest);
   - commit statuses: `repos/<r>/commits/<sha>/statuses?per_page=100` (GitHub keeps every status posted, newest first).
   Red: a completed check run concluding `failure`/`timed_out`/`startup_failure` (ci-verdict's set; `cancelled` is
   excluded, since a superseded run is not a red verdict), or a status with state `failure`/`error`, whose name/context
   is not on `--allow-fail`. Any red entry makes the head red for good → `failed` `failed-then-rerun`. Checked, in
   train mode, on the pinned audited head AND the head about to merge, right before the merge.
   **Decoding, per endpoint**: `gh api --paginate` applies `--jq` to EACH page, so the filter flattens a page into one
   JSON object per line. Check runs (the page is an object wrapping `check_runs`):
   `{page: true, total: .total_count, n: (.check_runs | length)}, (.check_runs[] | {name,status,conclusion})` — one
   metadata line per page, emitted even for an empty page, then its rows. Statuses (the page is an array):
   `.[] | {context,state}`; an empty array emits nothing, which is an empty history, not an error.
   **Completeness** (`checkRunsIncomplete`): a gh error or non-zero exit (including one after earlier pages printed),
   any line that is not a JSON object of one of the expected shapes, no page metadata, pages that disagree on the
   total, or page counts / rows received / `total_count` not all equal is `refused` `attempts-unmeasured` (absence is
   never green).
   **Observed history, re-read after landing**: the pre-merge read cannot see a failure posted between it and the
   merge (GitHub offers no server-side binding of attempt history to a merge). After the merge the train reads both
   histories for the audited and merged heads again; newly red, or unreadable, makes that PR **merged-unverified**
   (`postMergeHistory`, exit 1). Its remediation differs from 5a: the head is already known red, so a later green run on the squash commit does not clear it (a rerun may diagnose, never clear); the report says revert or fix forward, decided from the failing check.
   **The guarantee is narrowed to what GitHub still lists**: the commit check-runs listing covers the 1000 most recent
   check suites, and history is subject to retention. A train runs within days of the audit, so a head with fewer than
   1000 suites is fully listed; the doc states this boundary. Durable attempt evidence kept outside GitHub is out of
   scope.
5. **Behind without assuming the ruleset** (#16, #18). In train mode, once every check is green and the merge state
   is mergeable (CLEAN/HAS_HOOKS/UNSTABLE-explained), ask `gh api repos/<r>/compare/<base>...<head>` for
   `behind_by` and the base commit it compared (`base_commit.sha`, the TESTED BASE). `> 0` → the SAME update path as
   `BEHIND` (update-branch, own-update verification, re-wait, `maxUpdates` cap). `mergeStateStatus === 'BEHIND'` keeps
   working as today. Unreadable → `refused` `behind-unmeasured` (skip). Outside `--train` nothing changes.
5b. **Decided: a BEHIND PR is updated before it merges, never merged as-is** (coordinator question, 2026-12-05). With
   "require branches up to date" off, GitHub lets a behind-but-green PR merge, and its `pull_request` checks ran on the
   merge ref (`refs/pull/N/merge`), which is computed against the base AS IT WAS when CI ran. That base has since
   moved, so a green merge-ref run is evidence about an older base and is not accepted. The train asks `compare`
   for `behind_by` and, when it is above 0, runs update-branch, re-waits CI on the new head and merges that. It costs
   one CI run per behind PR (serial, N not N²). A consumer that accepts merge-ref evidence uses plain `--merge`.
   **The train never uses `base.sha` to decide what a PR changed.** It never computes a PR's diff at all. The only base
   sha it reads is `compare`'s `base_commit.sha`, the base-branch TIP at the moment of comparison, and it reads it for
   one purpose: checking, after the merge, that the squash commit's first parent is that same tip (5a). A gate that
   does need a PR's changed set takes it from the merge-base (`scripts/lib/push-range.mjs`), not from `base.sha`.
5a. **What is guaranteed about the base, and what is only detected** (#16, #19). With `--match-head-commit`, GitHub
   binds the merge to the PR head; only a base that REQUIRES up-to-date branches also binds it to the base. A base
   without that (WCA's choice) can advance between our compare and our merge. The train does not refuse such a base
   (the consumer chose it, and refusing would make the train unusable there); it DETECTS the race: after the merge
   it reads the squash commit's first parent and compares it with the tested base. A mismatch is reported on that
   PR's result as `landedOnUntestedBase: {tested, actual}` and in the report text, so the coordinator knows that PR's
   CI did not run against what it landed on. Such a PR keeps verdict `merged` (it happened and cannot be undone
   automatically) but is **merged-unverified**: the whole run exits **1** with `ok: false`, and the report names the
   remediation against the exact squash sha: get CI for THAT commit (its push run on the base branch) and revert it if
   that run is red; a later tip's CI includes other commits, is not attributable to the PR, and calls for
   investigation before any revert. A first parent
   that cannot be read is the same (`landedBase.state: 'unmeasured'`, exit 1). Under the lease the train is the serial
   merger, so the window is a foreign merge in the seconds between compare and merge.
6. **No local base at all** (self-healing stale base). The train reads base, head, behind-ness and merge state only
   from GitHub, and updates a behind PR on GitHub. A stale local `main` cannot make it refuse, and nothing local is
   fetched, checked out or reset. This is the fix for the 2026-12-04 `fleet land` refusal class, stated as an
   invariant in the doc and pinned by a test (the fake `gh` is the only I/O the train gets; no git runner is
   injected).
7. **Machine lease for the whole train** (#14, #16). The CLI wraps `runQueue` in `runUnderLease` exactly as
   `sync-pr.mjs` does: `kind: 'gate'`, `priority: 'high'` (lease-run docstring: "a train is `high`"), holder
   `ci-merge-train`, `waitMin` from `--lease-wait <min>` (default 30, ≤ 720), `forMin` 30 with the lease's own
   heartbeat renewal, `endTurn: true`, `inheritedToken` from `FLEET_LEASE_RUN_TOKEN` (a train started under
   `fleet lease run` runs inside that lease), `launcherWatch` when waiting. Not granted → envelope
   `{ok:false, lease:{outcome, reason}}`, exit 3 ("not yet"), and NOTHING was read or merged. Lease error →
   exit 1. A `deps.lease === null` seam disables it for tests (sync-pr's seam). Coordination: the parallel
   `ces-load-lease` session is making the lease load-aware; this plan only CALLS `runUnderLease` and adds no
   option, so its change lands underneath without edits here (told that session 2026-12-05).

### Right-sizing

- **Band-aid**: a doc recipe ("loop `ci-merge --merge` one PR at a time") — leaves skip, ever-red, behind-without-
  strict and the lease to each consumer, which is the hand-rolled loop we have now.
- **Over-built**: a consumer `ship-train` with manifests, provenance trailers, a store reader and sync.
- **Chosen**: four options on the existing synced primitive plus one lease wrapper in its CLI. Each serves a stated
  current requirement; nothing is persisted.

### Results and exit precedence

| Result (per PR) | Meaning | Train continues |
|---|---|---|
| `merged` | squash-merged at the pinned or verified-updated head | yes |
| `failed` (`check-failed`, `failed-then-rerun`) | red now, or red in any earlier attempt | yes (skipped) |
| `refused` (`head-mismatch`, `head-moved`, `conflicts`, `blocked`, `behind-unmeasured`, `attempts-unmeasured`, `behind-after-max-updates`, `update-branch-failed`, …) | not mergeable, or nothing measured | yes (skipped) |
| `timeout` | checks still pending at `--timeout-min` | yes (skipped) |
| `merge-unconfirmed` | merged per gh, read-back failed | yes (reported; next PR re-reads GitHub) |
| `merged` + `landedOnUntestedBase` / `landedBase.state: unmeasured` / `postMergeHistory` (red or unmeasured) | merged-unverified: the base moved under it, or could not be read | yes (reported with remediation) |

Exit code (whole run): **1** when any PR is `failed`/`refused`/`merge-unconfirmed`/merged-unverified or the lease errored; else **3**
when any PR timed out or the lease was not granted ("not yet"); else **0**. Envelope:
`{ok, mode: 'train', exitCode, lease: {outcome, reason?, waitedMs?}, results[], report}`; `ok` is `exitCode === 0`.

## 6. Sustainability Notes

- **Assumption**: GitHub's `compare` `behind_by` and `check-runs?filter=all` keep their shape. Both are read through
  one function each, so a change is one edit; an unexpected shape reads as unmeasured (skip), never green.
- **Assumption**: the lease API (`runUnderLease`) keeps its options. The CLI passes only existing options.
- **Extension**: `--train` could later take its PR list from `fleet status` ready PRs; out of scope (the coordinator
  names PRs and audited heads explicitly, which is the point of the pin).

## 7. File-Level Plan

- `scripts/lib/ci-merge.mjs` (modify) — `processPr` gains `o.train` (ever-red check before merge; behind via
  compare); new exports `classifyAttempts`, `readAllAttempts`, `readBehindBy`; `runQueue` gains
  `continueOnFail`. Pure decisions stay separately testable. (#1, #11)
- `scripts/ci-merge.mjs` (modify) — flags `--train`, `--lease-wait`; `--pr n@sha` parsing into per-PR pins;
  argv contradictions; lease wrapper (`runUnderLease`, `machineDir`, `repoIdentity`, `launcherWatch`,
  `LEASE_RUN_TOKEN_ENV`); envelope carries `lease`. (#13, #14)
- `tests/ci-merge.test.mjs` (modify) — Tier-3 seam (synced CLI): every new behaviour red-then-green in the same
  commit (§9), plus a closure check: `getSyncClosure()` (`scripts/lib/sync-inventory.mjs`) contains every lease module
  `scripts/ci-merge.mjs` now imports, so a consumer receives them.
- `tests/anthropic-thinking-block-reads.test.mjs` (modify) — roots in `os.tmpdir()` instead of `<repo>/.audit`
  (the labeller's `repoRoot` is only its cache root, `scripts/lib/work-unit-labels.mjs:136`).
- `skills/ship-checked/references/ci-merge.md` (modify) — `## Train (consumers)` section: usage, the rules above,
  exit codes, lease behaviour, "never local main". Stays under the 12,000-char skill-size line.
- `skills/ship-checked/references/train-mode.md` (modify) — one sentence after the source-gate paragraph pointing
  a consumer to `ci-merge --train`.
- `docs/plans/consumer-merge-train.md` (create) — this plan.

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:check`, `npm run guards:preflight`,
targeted `node --test tests/ci-merge.test.mjs tests/anthropic-thinking-block-reads.test.mjs`; full suite runs in
GitHub Actions (`full-suite.yml`).

## 8. Risk & Trade-off Register

- **More CI in WCA, on purpose**: with strict branches off, the train still updates a behind PR and re-runs its CI.
  That is N serial runs per train (each PR once more), not N² — the cost that buys "CI-green against the base it
  lands on". A consumer that prefers merging at the audited head untouched can keep using plain `--merge`.
- **Lease held while waiting on remote CI**: the train mostly polls, but its updates start CI that may run on this
  machine (same-host runners), and the incident was exactly concurrent trains. Holding `gate` serialises trains and
  heavy local runs; `forMin` renews by heartbeat; `--lease-wait 0` refuses at once.
- **`cancelled` not counted as red**: a cancelled-then-green head merges. Concurrency-group supersession cancels
  routinely; counting it would skip most PRs. A cancelled run is not a failing verdict.
- **Update-branch race**: a foreign push in the same instant as our update is indistinguishable (documented today);
  the pin + `--match-head-commit` still means GitHub rejects any head we did not wait on.
- **Deferred**: auto-selecting ready PRs from fleet; a `record-ship-event` per consumer train (record-catchup covers
  the record half).

## 9. Testing Strategy

Unit tests with the existing fake `gh` (`tests/ci-merge.test.mjs`), each a negative control first:

| Behaviour | Oracle (fake gh) | Pass condition |
|---|---|---|
| per-PR pin parsed; train without a pin | `buildOptions` | `--pr 7@<40hex>` → pin; `--train --pr 7` / `7@abc1234` (abbreviated) / `7@xyz` / `7@a,7@b` → ArgvError; `--train --follow-head` → ArgvError; `--head` + `@` → ArgvError |
| foreign two-parent head | update-branch, new head's parents `[old, X]` with X NOT in base | `refused head-moved`, no merge |
| failing-then-success status | `statuses` history has `failure` then `success` for one context | `failed failed-then-rerun` |
| landed on an untested base | compare base_commit `b1`, squash first parent `b2` | merged, `landedOnUntestedBase` set, exit 1, report names the remediation |
| history decoding, complete | two check-run pages with consistent totals; an empty status array | merges (complete history, empty = clean) |
| history decoding, incomplete | malformed line; gh exits 1 after printing a page; total ≠ rows; nonzero total on an empty page; pages disagree; rows without page metadata | `attempts-unmeasured`, no merge |
| failure after the pre-merge read | first history read green, post-merge read red | merged, `postMergeHistory` red, exit 1, remediation names the squash sha |
| exit precedence | tables of mixed results | 1 beats 3 beats 0 as specified |
| sync closure | `getSyncClosure()` | contains `scripts/lib/fleet/lease-run.mjs`, `lease.mjs`, `lease-cmd.mjs` |
| lease config error | `FLEET_MACHINE_DIR` relative | exit 1, nothing read or merged |
| head ≠ pin → skipped, queue continues | views for PR 7 (other head), PR 8 green | 7 `refused head-mismatch`, 8 `merged`, exit 1 |
| red PR skipped, next merges | 7 failing check, 8 green | 7 `failed`, 8 merged; only ONE `pr merge` call |
| ever-red after green rerun | rollup green; `filter=all` has a `failure` attempt | `failed failed-then-rerun`, no merge |
| ever-red on the audited head after update | audited head had a failed attempt, updated head clean | not merged |
| allowed name failing in history | `--allow-fail x`, attempt `x` failure | merges |
| attempts unreadable | api status 1 | `refused attempts-unmeasured`, no merge |
| behind with strict OFF | merge state CLEAN, compare `behind_by` 2 | update-branch called, re-wait on new head, merge pinned to the NEW head |
| behind unreadable | compare fails | `refused behind-unmeasured`, no merge |
| not behind | `behind_by` 0 | merges at the pinned head, no update |
| no train → no extra calls | plain `--merge` | no `compare`/`check-runs?filter=all` call (existing behaviour preserved) |
| one PR at a time | two PRs | PR 8's first `pr view` comes after PR 7's merge/skip (call order) |
| lease not granted | `main` with injected lease stub returning not-granted | exit 3, zero gh calls |
| lease wraps the queue | lease stub records `{kind, priority, holder}` and runs the job | `gate`/`high`/`ci-merge-train`; queue ran inside |
| thinking-block test in a clean checkout | no `.audit/` in the worktree | suite passes (verified red→green in this worktree, which has no `.audit/`) |

**Proof plan.** Each row above is a red test first (asserted against the pre-change code where the behaviour is a
change: "queue stops" → "queue continues"; "rerun reads green" → "failed-then-rerun"), then green. Report evidence:
the targeted `node --test` counts and the CI run on the PR head.

## Audit trail

- **/audit-plan GPT rounds (2026-12-05)**: R1 H4 M2 (6/6 accepted), R2 H3 (3/3 accepted), R3 H2 M2 (4/4 accepted).
  Acceptance stayed at 100%, so every round bought real corrections (pin identity, update attribution, status history,
  exit contract, page completeness, the untested-base and late-failure detection). Stopped at the 3-round default cap;
  the R3 fixes were applied without a fourth GPT round and go to the final gate.
- **Gemini final gate (plan)**: APPROVE, 0 blocking, 2 debt (G1 remediation for a post-merge red must not let a green squash run clear it; G2 stale exit prose in decision 3). Both fixed in the plan and code before implementation closed, so no debt carried.
- **/audit-code R1 (2026-12-05)**: H4 M6 L1; 10 accepted, 1 dismissed (M6, an adjacency-wave bound, not code). Design changes it drove: the base branch is locked at the first read (`base-changed`; post-merge `landedOnOtherBranch`); the audited head's history is checked BEFORE any update-branch; history records are type- and value-validated (`HISTORY_SHAPES`) and a non-array status page is a jq error; a merged-unverified PR STOPS the train (rest `not-attempted`) instead of continuing; per-cause remediation (`remediationLines`); canonical PR numbers; a real-lease integration test.

## Follow-up: the host-load gate (after #600, 2026-12-05)

The load-aware lease (`docs/plans/fleet-lease-host-load-aware.md`, #600) adds a host gate to `runUnderLease`. Two
refinements to the train, asked for by the coordinator:

- **`host-busy` is reported, not lost.** A refused grant's `code` is carried into the envelope (`lease.code`), and
  `host-busy` renders as "the machine is busy; retry when it has capacity". Exit code unchanged: 3, nothing read or
  merged. A run that was granted carries no code.
- **A bad `FLEET_HOST_*` variable is the caller's argument error (exit 2).** The train builds the gate itself with
  `hostGateFromEnv(env)` from THIS run's environment (the deps seam, not `process.env` inside the lease), maps
  `HostLoadConfigError` to `ArgvError`, and does so before the lease directory, the repo identity or GitHub is touched.
  `FLEET_HOST_LOAD=off` passes `hostGate: null`, the lease's own off switch.

Tests: host-busy via a stubbed lease and via the REAL lease with a busy gate (zero gh calls, exit 3); the gate taken
from the run's environment (off → null, on → a function); a bad variable rejects in `main` and exits 2 from the CLI.
The earlier real-lease slot test passes `hostGate: null`, so a busy machine cannot make it flaky.
