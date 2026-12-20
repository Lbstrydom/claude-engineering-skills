# Plan: `arch:drift` turns red on new copies, not on a score

- **Date**: 2026-12-20
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (one CLI, its report, one weekly check; JavaScript)
- **Target domain(s)**: `arch-memory`, `shared-lib`
- ⚠ **Cross-domain work**: the pure rule lives in `scripts/lib/`, the CLI in `scripts/symbol-index/`. That is the existing split for `duplicate-floor.mjs` and `drift-measurability.mjs`.
- **Related, not blocking**: the near-duplicate matcher used by `/audit-code` is being fixed in its own session. §2.6 states the seam.

## Progress

- [x] Phase 1: the pure rule (`copy-baseline.mjs`, `tests/copy-baseline.test.mjs`). The list file itself is not created here: the coordinator generates it after merge.
- [x] Phase 2: the CLI, the report and the architecture map (`drift-verdict.mjs`, `drift.mjs`, `render-mermaid.mjs`, `arch-render.mjs`). The real-Postgres test is written but not run (no Docker running); see Surprises.
- [x] Phase 3: the missed-run check (`drift-run-record.mjs`, `drift-run-check.mjs`, the `drift-run` entry). Committed together with Phase 2, because `drift.mjs` writes the record.
- [x] Phase 4: docs (`architecture-index.md`, the runbook row). `.audit-loop/duplicate-copies.json` is not created here (see Phase 1).
- [x] Rollout: claude-engineering-skills list, 0 entries, generated from the index at `371c5432a` (2026-12-20)
- [x] Rollout: ai-organiser list, 0 entries (its PR 276, 2026-12-20)
- [x] Rollout: wine-cellar-app list, 32 groups (its PR 1811, 2026-12-20). All three repos measured green the same day

**Stopping point**: Louis approved building it on 2026-12-20; phases 1 to 4 are built and audited. Not marked Complete: the wine-cellar-app list and the live check (last proof-plan row) remain.

**Plan audit (2026-12-20)**: three GPT rounds, 14 findings: 13 accepted and fixed here, 1 dismissed (the store's unique keys already rule it out). Gemini final review: approve, one low finding on line endings, fixed here afterwards. The Mermaid diagram was not validated because its server was unavailable.

**Code audit (2026-12-20)**: three GPT rounds, 27 findings: 18 accepted and 9 dismissed. Every accepted code fault is fixed with a test that fails without the fix; the one left open is the real-Postgres run, which the pull request must show before merging. Dismissed: three that need two names in one group (the hash covers the name), the missing CES list (made after the merge), an end-to-end map test, the instant between the last check and the file replacement, and three on cost or size with no realistic input. Gemini final review, every changed line read: approve, one low finding on a test fixture, fixed afterwards.

## Surprises & Discoveries

- No migration is needed. Calling the existing `top_duplicate_clusters` at floor 0 and again at floor 6 tells large clusters from small ones, so the rule can be computed from two reads (§2.2).
- The starting lists are small (§1.3), so "only new copies count" hides little.
- `arch:drift` on the CES repo reports UNMEASURED today, because its index trails `main`.
- **Build, 2026-12-20: the DB suite cannot run on this machine today** (Docker Desktop is not running), so the real-Postgres test of the two reads is written and unrun. **Closed the same day:** it ran and passed in CI on `main` at `f8d429da4` (postgres-parity run 50627849175: 771 DB tests passed, 0 failed, 0 skipped).
- **Build, 2026-12-20: `path-classifiers.mjs` was retagged to `shared-lib` in `.audit-loop/domain-map.json`.** `copy-baseline.mjs` (arch-memory) imports `isTestFile`/`isDocExampleFile`, which sat in `audit-orchestration`; `tests/arm-vocabulary-layering.test.mjs` failed on `arch-memory -> audit-orchestration`, and the reverse edge already exists, so declaring it would close a cycle. The file imports nothing, so it follows the existing "RETAG, not move" precedent (`control-markers.mjs`). The same applies to `drift-run-record.mjs` (imported by the top-level `drift-run-check.mjs`, whose domain `scripts` may not depend on arch-memory): retagged to `shared-lib`.

## Decision Log

- **D1. Red is decided by comparing copies with a recorded list, not by a score.** Rejected: raising the threshold of 20. The number has no recorded rationale, and one 10-file helper adds 45 pairs while nine separate two-file copies add 9.
- **D2. A copy is identified by kind, name and file, not by body hash.** The hash includes the body, so editing both copies the same way would otherwise look like a brand-new copy. Rejected: recording the hash.
- **D2b. Moves are not detected.** The first draft accepted a new file when a listed one had gone. Audit round 1 showed that deleting one copy and adding another elsewhere looks the same. A renamed file is therefore red, the report says it may be a rename, and a person edits that entry.
- **D3. The committed list is the switch.** A repo without the file keeps today's score rule, so syncing this change turns nobody red. Rejected: an env var or flag, which would be a second setting to drift apart from the list.
- **D4. The list is read at the snapshot's commit, not from the working tree.** The index describes one commit; a list from another branch would be compared with code it does not describe.
- **D5. The tool only ever shrinks the list.** Growth is a reviewed hand edit of one entry, as `updatedBaseline` in `scripts/lib/size-ratchet.mjs` already requires. A copy that should stay gets a `@duplicate-justification` with a reason instead. Rejected: walking git history to police hand edits; the diff in review already shows them.
- **D6. Copies that disappeared do not turn the check red.** The report says which entries can be removed. Rejected: failing on a shrink as the size gates do. Those run at push, where the author can act; this one opens a weekly issue, and an issue for good news teaches people to ignore it.
- **D7. Fuzzy matching stays out of this check.** Decided with Louis on 2026-12-20: fuzzy matches are advice at code review.
- **D8. Layering keeps its present power.** Violations alone still turn the check red at today's level (2 x violations > threshold). Dropping them silently would weaken a gate nobody asked to weaken.
- **D9. The missed-run check looks at the last measured run, not at the index's age.** The first draft read snapshot dates from the store. Audit round 3 showed that another refresh would hide a job that never ran, and that reading several repos' stores needs a mapping nobody maintains.
- **D10. "No list" is told from "git failed" with `git ls-tree`, not with `gitShowFileAtRevision`.** The show helper returns `BAD_REVISION` both for a missing path and for a bad or unknown commit. `gitPathAtRevision` asks `ls-tree` (exit 0 and empty = absent; non-zero = unreadable, reason `copies-list-unreadable`), then the show helper reads the file. A snapshot with no commit is also `copies-list-unreadable`.
- **D11. `--update-copies-list` prints a one-line result and exits 0; it does not print the verdict, write `--out`, or write the run record.** It is a maintenance action, not a measurement.
- **D12. Only a GREEN, AMBER or RED result writes the run record.** The plan says "exit 0 or 1"; score mode exits 0 for `UNKNOWN`, which was not measured, so it writes nothing.

## Outcomes & Retrospective

Shipped 2026-12-20 in PR 739. Lists are in place for claude-engineering-skills and ai-organiser, both empty.

## Idempotence and Recovery

- Every read is safe to repeat. `--update-copies-list` writes one file from one snapshot, so two runs from the same starting point give identical bytes. After the first write, a second run refuses until the change is committed and indexed (§2.3).
- Undo for one repo: delete its `.audit-loop/duplicate-copies.json`; the score rule returns at the next refresh.
- Undo for all: revert the commit and re-sync. There is no database state; the run files can be deleted freely.

## 1. Context Summary

### 1.1 What exists

`arch:drift` scores the whole indexed repo: the sum of n(n-1)/2 file pairs over every group of identical functions, plus twice the layering violations. It is red above 20. The score counts tests, treats a two-line helper like a 60-line function, and cannot say whether anything is *new*. A red result therefore stays red until the backlog is cleared, and gets ignored.

### 1.2 Code Trace (all read at 4f074b87e)

`scripts/symbol-index/drift.mjs:270` `main` → `assessDriftMeasurability` (`scripts/lib/symbol-index/drift-measurability.mjs`), which exits 3 when the index is not proven current → `computeDriftScore` (`scripts/lib/store/arch/neighbourhood.mjs:37`) → `driftScore` (`scripts/lib/db/rpc.mjs`) → SQL `drift_score` (`supabase/migrations/20261030130000_duplicate_min_lines_floor.sql`).

- The verdict is one line: `classify(drift.score, threshold)` (`scripts/symbol-index/drift.mjs:379`). Exit code: `scripts/symbol-index/drift.mjs:507`.
- The report's duplicate list comes from `getTopDuplicateClusters` with `limit: 20` (`scripts/symbol-index/drift.mjs:386`). Its failure is swallowed, which is fine for a report and not for a verdict.
- Both SQL functions leave out rows with `duplicate_justified = true`, so justified copies are already handled.
- The hash covers name, signature and body, so every group has one name. Measured on all four repos: no group had two names.
- `scripts/symbol-index/render-mermaid.mjs` computes the same status separately for the architecture map.
- Test files: `isTestFile` and `isDocExampleFile` in `scripts/lib/audit/path-classifiers.mjs` are the existing classifiers.
- Consumers: ai-organiser's `arch-drift-local.ps1` runs `arch:drift` and reads exits 0 and 1. wine-cellar-app's `check-arch-drift-scoped.mjs` calls the two store functions itself and applies its own threshold. Neither breaks if the store functions stay unchanged.

### 1.3 What the new rule would record today

Measured 2026-12-20, read-only, on each repo's active snapshot (groups of identical production functions, justified ones excluded). The test filter was a scratch regex slightly wider than `isTestFile`, so the first real list may differ by a few entries.

| Repo | Copies of 6+ lines | Copies under 6 lines in 3+ files | Under 6 lines in 2 files (listed, never red) | Layering |
|---|---|---|---|---|
| wine-cellar-app | 9 groups, 22 pairs | 23 groups, 155 pairs | 47 | 0 |
| ai-organiser | 0 | 3 groups, 16 pairs | 8 | 0 |
| CES | 0 | 0 | 2 | 0 |
| storyline | 1 group, 1 pair | 0 | 0 | 0 |

### 1.4 Neighbourhood considered

The query (`get-neighbourhood`, coverage verified) returned only `review` results. Read by hand: `scripts/lib/size-ratchet.mjs` is the nearest precedent. It compares one number per file with a tolerance; this compares sets of files per function, so it is a sibling. Its policy (the tool only shrinks, growth is a hand edit) is reused.

## 2. Proposed Architecture

```mermaid
graph LR
  LIST["duplicate-copies.json at the snapshot commit"] --> READ["drift-verdict.mjs: read and assess"]
  SQL["top_duplicate_clusters at floor 0 and floor 6"] --> READ
  READ --> RULE["copy-baseline.mjs: pure rule"]
  RULE --> CLI["drift.mjs: exit code and report"]
  RULE --> MAP["render-mermaid.mjs: map status"]
  SCORE["drift_score"] --> TREND["score printed as a trend"]
  TREND --> CLI
```

### 2.1 The rule

Look only at files where neither `isTestFile` nor `isDocExampleFile` is true. Then a group of identical functions **qualifies** when:

- at least 2 production files hold a copy of 6 or more lines; or
- at least 3 production files hold a copy of any size.

| Finding | Meaning | Effect |
|---|---|---|
| `new` | A qualifying group holds a file that its list entry does not | **Red** |
| `gone` | A listed file no longer holds an identical copy, or its group no longer qualifies | Reported: the list can shrink. The line adds "if one copy was edited, check the other" |
| `belowRule` | Under 6 lines, in exactly 2 production files | Counted and listed |

**The test for `new`.** Each entry is a set of files for one kind and name. A group is old only when all its files sit inside **one** entry; otherwise its extra files, measured against the entry with the largest overlap, are new. With `A, B` listed, `A, B, C` is red because of `C`, and so is `A, C` after `B` was deleted: removing one copy never buys room for another. Entries with the same kind and name may not share a file (the parser refuses it), so there is at most one full match. The parser builds one lookup from kind, name and file to its entry, so one pass over a group's files finds the overlap with every entry. Ties go to the entry whose first file sorts first; that affects only the wording, not the result. No list of pairs is built, so a 100-file group costs 100 lookups however many entries share its name.

When a group of short copies reaches its third file it has no entry yet, so it is new. That is intended.

**Renames.** A renamed or moved file is red. When a listed file of that entry no longer exists at the snapshot's commit, the report adds "possible rename of X" so the fix is a one-line edit. It is a hint only and never changes the result.

**Why kind, name and file are enough.** The store allows one definition per repo, path, name and kind, and one row per definition per snapshot (`supabase/migrations/20260501120000_symbol_index.sql:47` and `:104`, 4f074b87e). Two same-named functions inside one file cannot both be in the index, so the list cannot confuse them. That blind spot belongs to the index and exists today.

Both limits are named constants in one module, with no settings (principle 10). No repo needs different values today.

### 2.2 Reading the groups

`measureCopies` calls `getTopDuplicateClusters` twice against one `refreshId`: at `minLines: 0` for all groups and at `minLines: 6` for the large ones. A group is large when the second read still shows at least 2 production files for it. Rows with an unknown size survive the floor, so unknown counts as large.

**Why two reads are complete and can be joined** (read in `supabase/migrations/20261030130000_duplicate_min_lines_floor.sql`, 4f074b87e): the function groups by `(signature_hash, kind)`, returns both as columns, so they are the join key. `file_paths` is `ARRAY_AGG(DISTINCT file_path)` with no cut-off. The only limit is the caller's `p_limit`. The floor drops rows below it before grouping, so the second read is always a subset of the first. A snapshot's rows do not change after it is published, so the two reads describe the same data.

A verdict needs the whole list, so a swallowed error or a cut-off list is not acceptable here. Each of these gives `UNMEASURED`, exit 3, with its own reason:

- `copies-read-failed`: either read failed.
- `copies-list-truncated`: either read returned as many rows as its limit of 5,000 (largest today: 248 groups).
- `store-not-migrated`: the store lacks the floor function.

The existing `--min-lines` option keeps affecting only the score.

### 2.3 The recorded list

`.audit-loop/duplicate-copies.json`, committed, next to `domain-map.json`:

```json
{
  "schemaVersion": 1,
  "copies": [
    { "kind": "function", "name": "isObj", "files": ["src/a.ts", "src/b.ts", "src/c.ts"] }
  ]
}
```

Sorted, with forward slashes and no dates or commit ids, so two runs on one snapshot give the same bytes.

- **Missing at the snapshot's commit** → today's score rule, plus one line saying how to create the list.
- **Present but invalid** (bad JSON, unknown version, missing or duplicate entries) → exit 2. An unreadable list is neither empty nor absent.
- **`--update-copies-list`** writes the working-tree file, under these conditions, checked in order. Any refusal leaves the file untouched and exits 2.
  1. The index is measured and the reads are complete.
  2. The list on disk, in the git index and at the snapshot's commit are the same, or all three are absent. Windows line endings are folded with `canonicalizeEol` (`scripts/lib/file-io.mjs`) before comparing, and the tool always writes LF. Otherwise someone has edited it, or the snapshot is older than the list: refuse and say which.
  3. All absent → record the current state (first run). Present → remove `gone` files and entries. If any copy is `new`, refuse and name each one.

  A second run changes nothing until the first result is committed and the index refreshed, because condition 2 then refuses.

### 2.4 Verdict and exit codes

With a list: `RED` when there is any `new` copy, or when 2 x layering violations is above the threshold; otherwise `GREEN`. There is no `AMBER` in this mode.

Layering violations come from the same database answer as the score. If either number is missing or not finite, a `new` copy still gives `RED`; otherwise the status is `UNKNOWN` (`INSUFFICIENT_DATA` on the map), never `GREEN`. This keeps REQ-correctness-fc6aa5ec and REQ-correctness-07f1765f. In list mode `UNKNOWN` exits 3, because exit 0 would let a weekly wrapper close its alert on a result that was not measured. Score mode keeps its exit 0.

Exit codes keep their meanings: 0 not red, 1 red, 2 cannot verify, 3 unmeasured. Consumers' scripts read these and need no change.

The score is still printed, labelled as a trend that decides nothing. Its formula is untouched, so the series continues.

`--json` keeps every current key and gains `copies: { mode: "list" | "score", new, gone, belowRule, listed }`. In `score` mode the arrays are `null`, not empty, because the question was not asked.

**Report size.** The markdown shows at most 20 groups per section and 10 files per group, and always prints the full counts and how many were left out. New copies come first. `--json` is complete.

**The architecture map** (`render-mermaid.mjs`) uses the same assessment and keeps its own behaviour around it. It still renders a stale or off-branch snapshot with its existing warning, and its guarded write and cleanup stay as they are. Only the status value changes source:

| Case | Map status | Extra |
|---|---|---|
| List present, reads complete | `GREEN` or `RED` | none |
| No list | Today's score status | none |
| Read failed or cut off | `INSUFFICIENT_DATA` | reason on stderr |
| List invalid | `INSUFFICIENT_DATA` | reason on stderr; rendering continues |

The shared function returns a result with a reason and never exits or throws for these cases; each caller decides what to do with it.

### 2.5 A check that never ran

`arch:drift` already reports `UNMEASURED` when it runs on a stale index, and weekly wrappers turn that into an alert. The gap is a job that never starts. ai-organiser's weekly task failed on 14 December because its working folder was gone, so its own failure reporting never ran.

**Who writes.** When `arch:drift` finishes with a measured result (exit 0 or 1), it writes `~/.audit-loop/drift-runs/<owner>%2F<repo>.json` with the finish time, status, snapshot id and commit. It is one small file per repo, replaced each time. An unmeasured or failed run writes nothing, so the file always means "last time this was really measured". If the write fails, the run warns and keeps its result; the missing update then shows up below.

The folder is in the user's home, next to the `~/.audit-loop.env` every repo here already shares. It therefore survives a deleted worktree, and it needs no store, no credentials and no mapping between repos and databases.

**Who reads.** `scripts/drift-run-check.mjs --repo <owner/repo>` (repeatable) exits 1 when the file is missing or older than 14 days, naming the repo, and 2 when the file cannot be parsed. It joins the CES weekly list as a source-repo-only check with no required environment. Fourteen days means one missed weekly run is tolerated and two are not.

**Which repos.** ai-organiser only, for now. wine-cellar-app joins when its weekly run uses `arch:drift`; today it uses its own script, which would never write the file. CES is not on it, because a check cannot vouch for the run it is part of. storyline no longer runs from this machine.

**What this does not cover.** The CES weekly checks run when someone pushes to CES and they are overdue. If nobody pushes to CES for weeks, nobody is watching. Accepted: CES is pushed most days, and a separate scheduler would itself need watching.

### 2.6 The seam with the near-duplicate matcher

| Piece | Owner | Shared how |
|---|---|---|
| Which files count as production | `isCopyEligiblePath` in `copy-baseline.mjs` (this plan) | The matcher imports it |
| `@duplicate-justification` parsing | `scripts/lib/duplicate-justification-pragma.mjs` (exists) | Both already use it |
| Fuzzy candidates, scoring, LLM review | The matcher session | Not used here |
| New exact copies in a change, shown at review | The matcher session | Not used here |
| "A justified copy changed, look again" | The matcher session, because it needs the change itself | Not used here |

Neither side waits for the other. If the matcher lands first with an equivalent path rule, this plan imports that one instead of adding a second.

### 2.7 Execution model

One chain, in order: prove the index current → read the score → read the list → **branch**.

- *No list*: today's path, unchanged, including its fallback on a store without the floor function. The two group reads of §2.2 are not made, so an old store cannot turn a working check into an unmeasured one.
- *`--update-copies-list`*: read the groups in both cases, then follow §2.3. This is the only way the group reads run without a list.
- *List present*: read the groups → assess → print → exit. Any failed read stops before a verdict.

The only writes come last and are atomic: the list under `--update-copies-list`, and the run file of §2.5.

## 6. Sustainability Notes

**Right-sizing**

- *Band-aid*: raise the threshold, or set `--min-lines 6` everywhere. Both hide short copies spreading through many files, and neither separates old from new.
- *Over-engineered*: a table of copies with owners, expiry dates and a dashboard; per-folder limits; policing list edits through git history.
- *Chosen*: one committed file, one pure module and two existing queries. The current requirement is a red that always means "something new to deal with".

**Assumptions that could change**

- Function names are stable. Renaming every copy of a function at once reads as new copies; the fix is a hand edit of one entry.
- Two modes exist only for the rollout. **Retire the score verdict** once CES, wine-cellar-app and ai-organiser each have a list on `main`. A repo without a list then becomes unmeasured.

**Manual or scripted**: the lists are generated by the tool; the code is written by hand.

**Deferred, with the reason it is independent**

- A weekly list of *close* (not identical) copies. Nothing here calls the matcher. Revisit once the matcher shows at least 90% of its findings are worth acting on.
- Moving wine-cellar-app's own drift script to this rule. It keeps working unchanged, and its repo decides.
- Repairing ai-organiser's scheduled task. That script belongs to its repo; §2.5 makes the failure visible.

## 7. File-Level Plan

| File | Change |
|---|---|
| `scripts/lib/symbol-index/copy-baseline.mjs` (create) | Pure rule, no I/O: `LARGE_COPY_MIN_LINES`, `SMALL_COPY_MIN_FILES`, `isCopyEligiblePath(path)`, `qualifyClusters(all, large)`, `parseCopiesList(text)`, `assessCopies({clusters, list, fileExists})`, `nextCopiesList(assessment, list)`, `serializeCopiesList(list)` |
| `scripts/lib/symbol-index/drift-verdict.mjs` (create) | The reads: `readCopiesList({root, commitSha})` through `gitShowFileAtRevision`, `measureCopies({...deps})`, `decideDriftStatus({copies, violations, score, threshold})`. The one place the status is decided |
| `scripts/lib/symbol-index/drift-run-record.mjs` (create) | `writeDriftRun`, `readDriftRun`: the one owner of the file's path and shape, with the folder injectable for tests |
| `scripts/symbol-index/drift.mjs` (modify) | Call `drift-verdict.mjs`, add `--update-copies-list`, write the run file after a measured result, drop the local `classify`, extend `--json` |
| `scripts/symbol-index/render-mermaid.mjs` (modify) | Take the status from `drift-verdict.mjs`, so the map and the check cannot disagree |
| `scripts/lib/arch-render.mjs` (modify) | `renderDriftIssue` gains a copies section, new ones first; the score line is labelled as a trend; the "Decision rule" text matches the mode |
| `scripts/drift-run-check.mjs` (create) | §2.5; reads the run file through `drift-run-record.mjs` |
| `scripts/maintenance-checks.mjs` (modify) | Add the `drift-run` entry |
| `docs/reference/architecture-index.md` (modify) | The rule, the list, how to accept a copy |
| `docs/runbooks/local-maintenance-checks.md` (modify) | A row for `drift-run` (a test holds this table to the check list) |
| `.audit-loop/duplicate-copies.json` (create) | The CES list |
| `tests/copy-baseline.test.mjs` (create) | The rule |
| `tests/drift-verdict.test.mjs` (create) | The reads, each unmeasured reason, the CLI with fake store functions |
| `tests/render-mermaid-drift-status.test.mjs` (create) | The map's status table (§2.4) |
| `tests/drift-run-check.test.mjs` (create) | Fresh, old, missing, unreadable; which results write the file |
| `tests/symbol-index-drift-justification.test.mjs` (modify) | The two reads against a real Postgres; already enrolled in both suite lists |
| `tests/maintenance-checks.test.mjs` (modify) | The check inventory |

### 7b. Implementation Phases

**Phase 1 — The rule**: the pure module and its tests. Files: `scripts/lib/symbol-index/copy-baseline.mjs` (create), `tests/copy-baseline.test.mjs` (create)

**Phase 2 — The verdict**: reads, CLI, report and map. Files: `scripts/lib/symbol-index/drift-verdict.mjs` (create), `scripts/symbol-index/drift.mjs` (modify), `scripts/symbol-index/render-mermaid.mjs` (modify), `scripts/lib/arch-render.mjs` (modify), `tests/drift-verdict.test.mjs` (create), `tests/render-mermaid-drift-status.test.mjs` (create), `tests/symbol-index-drift-justification.test.mjs` (modify)

**Phase 3 — The outside check**: Files: `scripts/lib/symbol-index/drift-run-record.mjs` (create), `scripts/drift-run-check.mjs` (create), `scripts/symbol-index/drift.mjs` (modify), `scripts/maintenance-checks.mjs` (modify), `docs/runbooks/local-maintenance-checks.md` (modify), `tests/drift-run-check.test.mjs` (create), `tests/maintenance-checks.test.mjs` (modify)

**Phase 4 — Docs and the CES list**: Files: `docs/reference/architecture-index.md` (modify), `.audit-loop/duplicate-copies.json` (create)

**Close-out (not a phase)**: `npm run bundle:deps`, `npm run plans:index`, `npm run check`, then the consumer sync.

**Rollout, after merge and sync**: in each consumer, refresh the index on `main`, run `--update-copies-list`, and open a PR with the generated file for its coordinator to review. CES opens none of these on its own.

## 8. Risk & Trade-off Register

| Risk | Handling |
|---|---|
| The first list blesses bad copies | It is a visible backlog: every report prints its size. wine starts with 32 groups and ai-organiser with 3, so clearing them is realistic |
| Someone adds an entry by hand to silence a red | Shows up as a one-line diff in review. Accepted (D5) |
| A removed copy comes back at the same path before the list is shrunk | Accepted (D6); the report keeps naming the removable entry |
| `isTestFile` misses a test folder such as `e2e/` | Those copies are judged as production code: louder, not quieter. Extending the shared classifier affects two other checks, so it is a separate change |
| A repo deletes its list and returns to the score rule | The report states which rule decided |
| The weekly job moves to another machine | Its run file would go stale and the check would say so; the repo is then taken off the list |
| The refresh that carries a new list fails | `arch:drift` is already unmeasured in that state |

## 9. Testing Strategy

Unit tests cover the pure rule and the verdict. The two reads run once against a real Postgres. Edge cases: groups that mix test and production files; copies of one function at 5 and 6 lines; two different functions with the same name; a whole folder renamed; two entries with the same name; two listed groups that become identical.

**Proof plan**

| Behaviour | Oracle | Pass condition | Evidence |
|---|---|---|---|
| A new production copy turns the check red | Red test: `A, B` listed, group `A, B, C` | Exit 1, naming `C`; the same input without `C` exits 0 | Test names |
| An old backlog alone is not red | Red test: score 108 over threshold 20, every pair listed | Exit 0, `GREEN`, score printed. Today's code exits 1 on the same input | Test names |
| Removing one copy does not pay for another | Red test: `A, B` listed, group `A, C`, `B` still exists | Exit 1 | Test name |
| Editing both copies the same way is not new | Red test: same files, different hash | Exit 0 | Test name |
| Short copies count from the third file | Test at 2 and at 3 production files, plus 2 production and 5 test files | Listed, red, listed | Test names |
| A read that failed or was cut off is never green | One test per reason in §2.2 | Exit 3 and the reason in stdout, `--json` and `--out` | Test names |
| An invalid list is never treated as empty | Tests for bad JSON, unknown version, duplicate entry | Exit 2 | Test names |
| No list means no change for a consumer | Same input, no list | Status and exit code equal to today's | Test name |
| The tool cannot grow the list | Run the update with a new copy present | Non-zero exit, file bytes unchanged | Test name |
| A Windows checkout is not mistaken for an edit | List with CRLF on disk and LF in git | The update proceeds | Test name |
| The update never overwrites someone's list | Four cases: list on disk only, staged only, edited on disk, snapshot older than the list | Exit 2, file bytes unchanged | Test names |
| A rename is red, with a hint | `A, B` listed, group `A, C`, `B` missing at the commit | Exit 1 and the text "possible rename of B" | Test name |
| The map never aborts on a list problem | Map run for each row of the §2.4 table, plus a stale snapshot | The stated status; the file is still written; the stale warning is still there | Test names |
| A large group stays cheap and readable | One group of 1,000 files | No pair list is built; 10 files shown and "990 more" | Test name |
| A repo without a list works on an old store | CLI and map, no list, store without the floor function | Same status and exit code as today; the group reads are never called | Test names |
| An unreadable score is never green | List present, no new copy, score or layering `null` or `NaN` | CLI: `UNKNOWN`, exit 3. Map: `INSUFFICIENT_DATA`. With a new copy: red | Test names |
| The two reads separate large from small in real SQL | DB suite: one 6-line and one 5-line group | `qualifyClusters` marks one large, one small | `npm run db:local` output |
| A job that never started is noticed | Run file 15 days old, 13 days old, and missing while the index is fresh | Exit 1, 0, 1; the repo is named | Test names |
| Only a measured result counts as a run | `arch:drift` ending green, red, unmeasured, and with an error | File written for the first two only | Test names |
| The first list can be created | CLI with `--update-copies-list`, all three locations absent, duplicates present; then the same with a failed group read | List written with every qualifying group; then exit 3 and no file | Test names |
| The live result matches the measurement | Run on CES after a refresh | 0 listed groups, or each difference from §1.3 explained | Command output |
