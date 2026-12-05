# Plan: a closed sync PR must not strand the manifest — adopt, and count refusals honestly
- **Date**: 2026-12-05
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLI + libs; stack `js-ts`)
- **Target domain(s)**: `shared-lib`, `install`
- ⚠ **Cross-domain work** — `scripts/lib/sync-divergence.mjs` (shared-lib) feeds `scripts/sync-to-repos.mjs` (install); the crossing already exists, this adds no new edge direction.
- **Tier-3 seam**: the consumer sync contract (AGENTS.md §Testing doctrine). Fix and tests land in the SAME commit, including a red repro.
- **Upstream report**: `137f312d-dd4c-4fb9-a7b7-62b78e3d715f` (storyline, 2026-12-05).

**Neighbourhood considered** (`get-neighbourhood`, coverage `verified`): one `precedent`
(`above-floor-cluster`) — `findUnabsorbedSyncBase` in `scripts/lib/sync-divergence.mjs`. Opened and **extended, not
duplicated**: it already answers "is the base the tip of an unabsorbed `chore/sync-*` ref"; the new questions ("what did that
sync commit replace?" and "was its PR closed unmerged?") are siblings that take its answer as input, composed in the existing
`readDivergenceVcs`. All other hits `review` band (`readDivergenceVcs`, `classifyAgainstBase`, `formatRefusalReport`, …).

## 1. Context summary

### The incident (measured by storyline, `sto-sync-665-divergence-refusals.md`)

Sync PR #665 (bundle `4b2b7955`) refused **9** files, all `diverged-stale-checkout`, naming `chore/sync-5cc17a2a` (#658) or
`chore/sync-ba716116` (#659). Both PRs were **CLOSED, never merged** (their branches had been cut from a tree with unrelated
in-flight work). For all nine: disk == `origin/main` byte-for-byte, and the gitignored `scripts/.sync-manifest.json` records the
newer hash the closed sync wrote. The run printed `Errors: 1`; the receipt recorded `divergenceRefused: 9`, `blockErrors: 0`.

### Code trace (all at `5da326d7`)

- `scripts/sync-to-repos.mjs:1299` — `baseHash` from the prior manifest; `classifyAgainstBase` → `diverged` (disk ≠ base).
- `scripts/sync-to-repos.mjs:1305` → `readDivergenceVcs` `scripts/lib/sync-divergence.mjs:530` → `readVcsState` (tracked, disk ==
  HEAD) then `findUnabsorbedSyncBase` `scripts/lib/sync-divergence.mjs:491` → returns the ref. **Detection is right.**
- `scripts/sync-to-repos.mjs:1312` → `decideAction` `scripts/lib/sync-divergence.mjs:328`: rule 2b (`priorUpstream === true &&
  !vcs.staleSyncRef`) deliberately skips stale checkouts; `:353` refuses `diverged-stale-checkout`.
- `scripts/lib/sync-divergence.mjs:549` `formatRefusalReport` prints "merge that sync PR if still open, `git pull --ff-only`, then
  re-run — NOT --overwrite-diverged". For a CLOSED PR no pull can ever absorb the base: **the remedy is a dead end**, and the
  only flag offered is the one the report forbids.
- `scripts/sync-to-repos.mjs:1654-1658` — the refusal block does `repoErrors++; totalErrors++` **once per target**, so 9 refusals
  read as `Errors: 1` in `describeRunSummary` `scripts/lib/sync-run-summary.mjs:99`.

### Why the stale-checkout exclusion exists, and why it is wrong for a closed PR

The exclusion (incident 2026-09-29) protects the **merged-but-not-pulled** case: writing into the stale checkout leaves
uncommitted edits that block the `git pull --ff-only` that fixes it. Three states share the local signature
(disk == HEAD, base only on a `chore/sync-*` ref):

| PR state | right remedy | what refusing does |
|---|---|---|
| MERGED, not pulled | pull | correct |
| OPEN | merge (or let the new sync PR supersede it) then pull | correct |
| **CLOSED, unmerged** | **replace — the base can never arrive** | refuses forever |

Only the PR's state separates row 3. Git cannot: `sync-pr` keeps the branch after closing ("closed, branch kept",
`scripts/lib/sync-pr.mjs:731`). So the oracle is GitHub, asked through `gh`, and an unanswered question fails CLOSED.

## 2. Proposed architecture

```mermaid
sequenceDiagram
  participant S as sync-to-repos.mjs
  participant V as readDivergenceVcs
  participant G as git (consumer)
  participant P as sync-PR oracle (gh)
  participant D as decideAction
  S->>V: relPath, baseHash, {syncPrOracle}
  V->>G: readVcsState, findUnabsorbedSyncBase
  alt staleSyncRef found
    V->>P: closure(ref) (cached per target)
    P-->>V: {state: closed|open|merged|unknown, number}
  end
  V-->>S: vcs (+ staleSyncPr)
  S->>S: vcs.priorUpstream (existing oracle)
  S->>D: vcs
  D-->>S: WRITE_LOUD diverged-closed-sync-pr | REFUSE (table)
```

### Decision rule (rule 2b, its stale-checkout exclusion narrowed)

Rule 2b today: `priorUpstream === true && !staleSyncRef` → WRITE_LOUD `diverged-prior-upstream`. Its comment states the only
reason for the exclusion: "the stale-checkout case keeps its own remedy (pull)". The fix lifts the exclusion exactly when the
premise of that remedy is false — **no pull can ever deliver the base**:

`WRITE_LOUD`, reason **`diverged-closed-sync-pr`**, iff ALL hold:

1. `vcs.matchesHead === true` — disk is exactly the consumer's committed HEAD (no uncommitted work can be lost);
2. `vcs.staleSyncRef` — the base is the tip of a `chore/sync-*` ref HEAD never absorbed (existing detector, unchanged);
3. `vcs.priorUpstream === true` — **the ownership proof (audit R2 H1)**: disk equals an earlier version of what upstream ships at
   this path (`createPriorUpstreamResolver`, the project's existing oracle for "nothing the consumer typed can be lost", rendered
   through today's outbound pipeline for rewritten destinations). This is independent of any branch history: a consumer
   customisation committed before the closed sync branch was cut is NOT an upstream version, so it fails here and keeps its
   refusal, whatever that branch overwrote;
4. `vcs.staleSyncPr.state === 'closed'` — the sync-PR oracle (below) proves no pull is pending.

`priorUpstream` is computed by the CLI after `readDivergenceVcs` (`scripts/sync-to-repos.mjs:1311`), as today; `decideAction`
stays PURE.

### The sync-PR oracle — "can any pull still deliver this base?" (audit R1 H1/H2, R2 H2)

Enumerating local refs cannot see a remote-only sync branch (R2 H2). So the oracle asks three questions, each answerable
authoritatively, and returns `closed` only when all three say so:

- **(a) the found ref's own PR is CLOSED-unmerged** — `gh pr list --head <branch> --state all --limit 50 --json
  number,state,headRefOid,isCrossRepository`; keep `isCrossRepository === false` AND `headRefOid === tip` (tip =
  `git rev-parse --verify <ref>^{commit}`); a full page (50 rows) is `unknown`. Any OPEN → `open`; else MERGED → `merged`; else ≥1
  CLOSED → closed (lowest number named); none → `unknown` (a pushed branch with no PR proves nothing). This names the PR.
- **(b) no sync PR is OPEN at all on the consumer repo** — `gh pr list --state open --limit 100 --json
  number,headRefName,isCrossRepository`, filtered to non-fork `chore/sync-*` heads, asked ONCE per target. This covers a
  remote-only open branch that might carry the same base (R2 H2) without fetching or enumerating refs: if ANY sync PR is open,
  the state is `open-unrelated` (its own row and remedy below: inspect, never "merge"). A full page is `unknown`.
  **Stated residual risk (audit R3 H1, dismissed)**: an open PR whose head is NOT named `chore/sync-*` yet contains the sync
  commit, and a sync PR merged into a NON-default branch, are not seen. Neither can deliver the base to this checkout by the pull
  the refusal would recommend; if the former later merged, it would bring OLDER upstream bytes and conflict visibly in review.
- **(c) the checkout is current with origin's default branch** — the base-lag result for this target is `measured` with outcome
  `current` or `fast-forwarded` AND the checkout is ON the base branch (new additive `onBase` field on `enforceBaseLag`'s result:
  today `current` also covers `off-base`). After that fetch/fast-forward, anything MERGED on origin is in HEAD — so a base that
  HEAD never held cannot belong to a merged PR, local or remote-only. Not established → `unknown`.

`gh` is asked only when a stale ref was found (zero calls in steady state); results cached per target (question b) and per
(branch, tip) (question a). **Bounds (R1 M1)**: each call `timeoutMs: 20000` via `spawnRunner`'s SIGKILL timeout; at most 8
distinct (branch, tip) pairs per target, beyond → `unknown`. `gh` is injected (#11). **The oracle never switches gh's active account (audit R3 M1)**: `createGhWithAccountFallback`
(`scripts/lib/sync-pr.mjs`) mutates global state with `gh auth switch`, which concurrent syncs of different consumers (the
consumer lock is per consumer) could interleave. The oracle's runner instead tries the active account and, on a
repo-not-resolvable answer, retries per other signed-in account with that account's token in the CHILD's env only
(`gh auth token --user <login>` → `GH_TOKEN`), reusing `parseGhAccounts` and `isRepoNotResolvable` (already exported). No global
state changes, so nothing to restore and no interleaving to test.

`readDivergenceVcs(repoRoot, relPath, baseHash, { syncPrOracle } = {})` gains `staleSyncPr`; with no oracle it is `null` and the
function behaves exactly as today (#18), so every other caller is unchanged.

### One decision and report table (audit R1 H5, R2 M1)

| Row | Condition | Action / reason | Receipt list | Remedy printed |
|---|---|---|---|---|
| uncommitted | disk ≠ HEAD, tracked | REFUSE `diverged-uncommitted` | `divergenceRefused` | three-way (unchanged) |
| committed, no sync ref | disk == HEAD, no stale ref | REFUSE `diverged-committed` (or 2b WRITE_LOUD if prior-upstream, unchanged) | as today | as today |
| closed + upstream-owned | 1-4 hold | WRITE_LOUD `diverged-closed-sync-pr` | `divergedOverwritten` (+`syncPr: N`) | "overwrote consumer content — an earlier upstream version; sync PR #N that carried the base was closed unmerged" |
| closed, NOT upstream-owned | stale ref, oracle `closed`, `priorUpstream !== true` | REFUSE `diverged-committed` | `divergenceRefused` | three-way: no pull is pending and the bytes are not upstream's, so it is consumer work |
| open, the carrier | question (a): the stale ref's own PR is OPEN | REFUSE `diverged-stale-checkout` | `divergenceRefused` | "sync PR #N carries this base and is open: merge it and `git pull --ff-only`, or close it; then re-run — NOT --overwrite-diverged" |
| open, unrelated | (a) closed, (b) lists other open sync PR(s) | REFUSE `diverged-stale-checkout` | `divergenceRefused` | "sync PR #M is open, so the sync cannot prove no pull will deliver this base; inspect #M — close it if superseded (`sync:pr` does), then re-run" — never "merge" (audit R3 H2) |
| merged | oracle `merged` | REFUSE `diverged-stale-checkout` | `divergenceRefused` | "`git pull --ff-only`, then re-run — NOT --overwrite-diverged" |
| unknown | gh failed / page full / no PR / base not fresh | REFUSE `diverged-stale-checkout` | `divergenceRefused` | "could not confirm the sync PR's state (`gh pr list --head <branch> --state all`): if it was CLOSED unmerged, re-run once gh can answer — the sync adopts it; if OPEN, merge or close it; if MERGED, pull" |

The unit test and the CLI e2e assert exactly the reason in this table for the "closed, NOT upstream-owned" row
(`diverged-committed`, three-way remedy), not `diverged-stale-checkout` (R2 M1).

Each refusal entry carries `staleSyncRef` (as today) plus `staleSyncPr: {state, number|null}` so the report renders its row.
Refusal entries flow into the committed receipt verbatim (`scripts/sync-to-repos.mjs:1689` passes `divergenceRefusals`;
`buildReceiptEntry` sorts, never strips — storyline's receipt carries `staleSyncRef`), so the PR state lands there too:
additive; readers key on `path`/`reason`.

LOUD, not quiet: printed per file and recorded in `divergedOverwritten`, exactly like rule 2b. **The base is untouched**: the
manifest hash is still what `classifyAgainstBase` compares against; the rule adds evidence about a divergence already found
(consumer-sync.md: the manifest hash, never HEAD, is the BASE). After the write the manifest records the written hash, as for
every write — it converges by WRITING, never by re-pinning.

### Remedy prose (`formatRefusalReport`, `describeReason`)

Exactly the "Remedy printed" column of the table above. `formatRefusalReport` groups the stale block by
`reason === 'diverged-stale-checkout'` (today it groups by `staleSyncRef` presence, which would wrongly pull the
closed-not-proven `diverged-committed` row — it still carries its ref — into the pull remedy), then sub-groups by PR state.

### Summary honesty (item 2)

Refusals are not counted in `totalErrors` any more. `sync-to-repos.mjs` keeps a run-level `refusalsByReason` map;
`describeRunSummary` takes `refused: {total, byReason}` and prints `Refused: 9 (diverged-stale-checkout 9)` beside `Errors: N`.
The headline still fails: `Sync completed with errors` when errors > 0, else `Sync completed with 9 refused file(s)` (yellow-red,
never the green `Sync complete`). **Exit code stays 1** when refused > 0 (`finishAndExit(totalErrors > 0 || totalRefused > 0 ? 1 : 0)`),
and the shared-config prompt gate (`totalErrors === 0`) also requires `totalRefused === 0`, so no behaviour gate silently loosens.
The per-target line already prints `9 diverged`; its separate `errors` count stops including the refusal.

### Item 3 (TEMP re-pin) — declined, with reason

**Band-aid**: a `--repin` CLI over `patchManifestWithExtraHashes`. **Over-built**: a `notes` field in `SyncManifestSchema` plus a
re-pin command with its own audit trail. **Chosen**: neither. With rule 2a the closed-PR case converges by an ordinary loud
write, so the only remaining re-pin trigger is "gh cannot answer", whose remedy is to make gh answer (the prose says how). A
re-pin primitive that rewrites the BASE is exactly what the consumer-sync invariant forbids as a routine path; a schema field
with no reader is a config surface no current requirement needs. Storyline's existing TEMP re-pin needs no reconciliation:
re-pinned entries classify `pristine`, the next sync writes them, and the manifest records the written hash. The upstream
report is closed with this rationale.

## 3. Sustainability notes

- Assumes `sync-pr` names branches `chore/sync-<sha>` (`SYNC_BRANCH_PREFIX`, already the detector's assumption) and that GitHub is
  the host. A non-GitHub consumer gets `null` → today's refusal with better prose; nothing breaks.
- The rule is a new row in an ordered decision table with its own reason and prose (`describeReason` contract: every reason has
  text), so a future state (e.g. "PR reopened") is one more row.

## 7. File-level plan

As built (the oracle moved out of `sync-divergence.mjs` during implementation: that file and `sync-pr.mjs` sit at the
1000-line ratchet, and the gh fallback needs `sync-pr.mjs`'s parsers, which `sync-divergence.mjs` cannot import without a cycle).

- `scripts/lib/sync-divergence.mjs` (modify) — `SYNC_PR_STATE`; `decideAction` rule 2c (closed + prior-upstream → WRITE_LOUD
  `diverged-closed-sync-pr`; closed otherwise → `diverged-committed`); `describeReason`; `readDivergenceVcs` optional
  `syncPrOracle` → `staleSyncPr`; `formatRefusalReport` groups by reason, one remedy per PR state.
- `scripts/lib/sync-pr-state.mjs` (create) — `classifyHeadPrs`, `listOpenSyncPrs` (PURE), `createSyncPrOracle` (questions a-c,
  caches, bounds), `createTokenFallbackGh` (never switches accounts), `syncPrOracleForTarget`, `recheckClosedPrAdoption`,
  `overwriteReceiptEntry`.
- `scripts/lib/sync-base-lag.mjs` (modify) — additive `onBase` on the base-lag result.
- `scripts/lib/sync-run-summary.mjs` (modify) — `createRefusalTally`; `refused` in the summary line and headline.
- `scripts/sync-to-repos.mjs` (modify) — oracle per target, re-read before an adopted write, PR state on refusals, `syncPr` on
  the overwrite entry, refusals tallied (not errors), exit code and prompt gate include refusals. Net +4 lines (ratchet tolerance 10).
- `tests/sync-closed-sync-pr.test.mjs` (create), `tests/sync-closed-sync-pr-e2e.test.mjs` (create), `tests/helpers/fake-gh.mjs`
  (create), `tests/sync-base-lag.test.mjs` (modify).
- `docs/reference/consumer-repo-layout.md` (modify) — §Consumer divergence paragraph.

## 8. Risk & trade-off register

- **gh accounts**: the oracle never runs `gh auth switch`; a second account is tried with a per-child `GH_TOKEN` only. The token
  lives in the child's environment (never argv, never logged).
- **Network in the sync.** Bounded: only for stale refs, cached per ref, timeout via the runner. Offline → `null` → refusal.
- **Race, local (audit R1 H3)**: cooperating syncs are already serialised by `acquireConsumerLock` (taken before any write). The
  network probe widens the existing read-hash → write gap, so for the new rule ONLY the CLI re-hashes the destination immediately
  before writing and refuses (`diverged-stale-checkout`, unknown remedy) if it no longer equals the hash the decision used. Every
  other write rule keeps today's gap — a pre-existing property, not widened by this change.
- **Race, GitHub (stated, not prevented)**: a PR reopened between the probe and the write is not detectable by the sync. The write
  is loud and receipt-recorded (`divergedOverwritten` with `syncPr`), so the reviewer of the resulting sync PR sees it; the
  consumer's sync PR diff shows the replaced bytes. No claim of protection is made beyond that.

## 9. Testing strategy (proof plan)

| Behaviour | Oracle | Pass condition |
|---|---|---|
| supersede-then-resync adopts (the incident) | real-git fixture: main@OLD, `chore/sync-aaa` commits NEW, back to main; base=NEW, disk=OLD; priorUpstream true; fake gh: CLOSED for that tip, no open sync PR; base fresh | **RED before**: `REFUSE diverged-stale-checkout`; **GREEN after**: `WRITE_LOUD diverged-closed-sync-pr` |
| open PR still refuses | same fixture, gh says OPEN for that tip | `REFUSE diverged-stale-checkout`, remedy names "#N is open" |
| remote-only open sync PR | that tip CLOSED, but question (b) lists another open `chore/sync-*` PR | refuse `diverged-stale-checkout` (open) |
| base not fresh | everything closed, `baseFresh: false` | refuse, unknown remedy |
| merged PR still refuses | gh says MERGED | refuse, remedy "pull" |
| gh unanswered fails closed | gh exits 1 / unparseable / no PR for that tip sha | refuse, remedy names the `gh pr list` command |
| consumer customisation, PR closed | oracle closed, `priorUpstream: false` (and `null`) | REFUSE `diverged-committed`, three-way remedy (R2 H1/M1) |
| uncommitted edit | disk ≠ HEAD | `diverged-uncommitted`, resolver never asked |
| resolver cached | 2 paths, same ref | gh called once |
| summary | `describeRunSummary` with refused 9 | contains `Refused: 9 (diverged-stale-checkout 9)`, `Errors: 0`, not `Sync complete` |
| fork PR | gh returns only an `isCrossRepository: true` CLOSED PR | unknown → refuse |
| full page | gh returns 50 rows | unknown → refuse |
| negative control | revert rule 2a locally | the incident test goes red (recorded in the PR body) |

**CLI e2e (audit R1 H4)** — `tests/sync-closed-sync-pr-e2e.test.mjs`, real `sync-to-repos.mjs` against a disposable consumer
(`tests/helpers/consumer-fixture.mjs` `runSyncCli`, which already accepts exec options). The fake `gh` needs no new config
surface: the test hard-links (copy on failure) `process.execPath` as `<tmp>/bin/gh[.exe]`, prepends that dir to `PATH`
(`path.delimiter`), and sets `NODE_OPTIONS=--require "<tmp>/fake-gh.cjs"` (double-quoted, as Node's NODE_OPTIONS parser accepts, so a temp path with
spaces survives; any existing NODE_OPTIONS is dropped for the child on purpose — audit R3 M2), from a temp dir whose name contains a space; the preload acts ONLY when `basename(execPath)` is `gh`,
answers from a JSON fixture file, and writes with `fs.writeSync` (a piped `process.stdout` is async on Windows and `exit()` would
drop it). Prototyped 2026-12-05 on this machine: resolves via PATH and returns the fixture. The consumer gets a bare local `origin` (so base-lag is MEASURED, question c) and the subject's disk bytes are an earlier
upstream version (the `tests/sync-stale-snapshot-e2e.test.mjs` technique, so question 3 holds). Cases: (a) the incident —
supersede-then-resync: the closed sync's bytes committed on `chore/sync-<x>` and pushed, `main` back at the earlier version,
manifest base = the closed sync's bytes, fake gh: that tip CLOSED, no open sync PR → exit 0, file written, receipt
`divergedOverwritten` reason `diverged-closed-sync-pr`, manifest records the written hash, summary `Refused: 0`; (b) same with
the fake gh exiting 1 → exit 1, file untouched, receipt `divergenceRefused`, summary `Refused: 1 (diverged-stale-checkout 1)`
and `Errors: 0`. The account fallback is unit-tested on its own (Gemini G2): retries with `GH_TOKEN` in the child env on a
repo-not-resolvable answer; fails closed when `gh auth token --user` fails; NEVER invokes `gh auth switch` (asserted over every
recorded call); the token never appears in argv.

## Audit trail

- /audit-plan, SID `audit-plan-1796506641237-313364`: R1 H:5 M:1 (100% accepted), R2 H:2 M:1 (100% accepted), R3 H:2 M:2 (75%
  accepted; R3 H1 dismissed as stated residual risk). Stopped at the 3-round default cap.
- Final gate (Gemini, round 1): `approve_with_debt`, 0 blocking. Both debt items (G1 module cycle, G2 fallback coverage) folded
  into the plan rather than carried as debt: each is a one-line placement / test decision.
- /audit-code, SID `audit-code-1796509024906-287300`: R1 H:3 M:13 (69% accepted), R2 H:3 M:2 (40%), R3 H:2 L:1, R4 H:1 M:1 (100%), R5 H:1 M:2 (67%), R6 **PASS H:0 M:0 L:2**. Stopped at the 6-round cap with one stable round (the skill asks for two); the round-6 wording fix was text only and re-tested, not re-audited.
  Fixed from the audit: explicit host+repo scoping on every gh call (`--repo github.com/o/r`, `api --hostname github.com`), strict row validation (any malformed row → unknown), open fork PRs block, one overall gh deadline propagated into the fallback chain, tips cached per target, quoted remedy command, an `insteadOf` rewrite between two GitHub repos → unknown, GitHub's own default-branch head must be an ancestor of HEAD (a mirror's freshness proves nothing), and fallback accounts restricted to github.com (an Enterprise token must never reach github.com). Each new guard was shown red by reverting it.
  Dismissed with reasons: non-sync-named open PRs carrying the commit and the GitHub-side race (the plan's declared residual risks, ruled three times), console.log for refusal lines (the file's own contract), and three test-shape nits that match sibling e2e fixtures.
- Final gate (Gemini, round 1): **APPROVE**, 0 blocking, 0 debt. It reports 320 changed lines it was not shown (`Code: PARTIAL`).
