# Plan: arch refresh cruise OOM + drift reports UNMEASURED
- **Date**: 2026-12-13
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend
- **Upstream report**: a8b53b6b-6651-41ad-b46a-63626a69556a (ai-organiser, HIGH)

## Progress
- [x] Phase 1 — cruise excludes disowned paths (2026-12-13 23:40)
- [x] Phase 2 — drift measurability verdict (2026-12-13 23:59)

**Stopping point**: code audited (3 GPT rounds, Gemini APPROVE); next: PR, merge, consumer sync, ai-organiser re-measure.

Audit trail: sid audit-plan-1797193903170-68236; R1 7 findings (6 accepted), R2 1 (accepted), Gemini 1 MEDIUM non-blocking (fixed). Stopped: converged.

## Surprises & Discoveries
- The OOM is not specific to incremental mode. All 123 touched files were extracted; the heap dies in the dependency-cruiser stage, which walks whole source dirs. Measured 2026-12-13 in ai-organiser at fe26731e, `--max-old-space-size=4096`: cruising `src` = 924 modules / 389 MB; `tests` = 1671 modules / 642 MB; `scripts` = heap out. `scripts/` is 945 MB on disk, almost all gitignored (`scripts/persona-harness/sessions/**/main.js` bundled backups, many >200 KB). With `scripts/persona-harness/sessions` and `scripts/.claude-skills` excluded, `scripts` cruises 234 modules in 409 ms at 73 MB.
- The morning's full refresh succeeded because it predates those session backups, not because full mode differs.
- Ownership (ignored AND untracked) was already computed, but applied to edges only **after** the cruise had parsed every file (`scripts/symbol-index/extract.mjs:811`, 1d364d28).

## Decision Log
- D1 — exclude disowned paths **inside** dependency-cruiser (via `doNotFollow`, see D10), built from the ownership set extract already holds. Rejected: more heap (not a fix; 8 GB also failed); adding `sessions` to a directory-name list (next vendored tree repeats it); passing an explicit file list instead of directory targets (changes which files are cruised and the coverage ratio).
- D2 — drift with a stale, off-branch or unprovable index, or a failed latest refresh, computes **no score** and exits 3 (`UNMEASURED`), the repo's existing unmeasured code (`scripts/maintenance-checks.mjs`, capture canary). Rejected: printing the score with a warning (the reported defect); exit 2 (infra error: cannot tell "re-run refresh" from "store broken"; both are non-green, and the status string is what a reader acts on).
- D3 — one **authoritative tip** is chosen first, then the index is compared with it: the local `<default>` tip when it strictly contains `origin/<default>` (unpushed commits on main, which the publish guard allows publishing), else `origin/<default>`, else (no remote ref) the local one. Compared against the default branch, not `HEAD`: only the default branch can publish. So an index still at origin while local main is ahead reads `index-behind`.
- D4 — a `running` latest run counts as failed only when `classifyHolderLiveness` (`scripts/symbol-index/refresh-lock.mjs`, `HEARTBEAT_STALE_AFTER_MS` = 20 heartbeat intervals) calls it `stale`: the same verdict the lock uses to reclaim it. A live refresh leaves the active index valid.
- D5 — the tip is the **local tracking ref, as last fetched**. drift is a read-only report and does no network fetch; every report says "as of the last fetch". A caller that needs the remote's current tip fetches first (the refresh it runs does not).
- D6 — ownership unknown (git could not be asked). Outside a checkout (materialised or non-git tree) the existing contract holds: cruise unfiltered, loud WARNING. Where `<repoRoot>/.git` exists, the cruise is **not run**: an unfiltered walk of a checkout is the OOM. The symbols still index, and the graph records `outcome: failed` coverage (reads `unverified`), the same path a thrown cruise takes. `disowned: null` (not asked) and an empty set (nothing disowned) stay distinct.
- D7 — no re-read after scoring: `drift_score` takes the checked `refreshId`, and a published snapshot's rows are not rewritten, so the figure describes the snapshot that was judged. A publish during the report makes it at most as old as the run itself.
- D8 — code audit: the cruise is refused when cwd is inside a disowned tree (the pattern would be empty-alternative); `.git` is detected with `lstat` up the parents, so a dangling link or a nested checkout still counts; a failed or diverged-and-shallow ancestry probe reads unknown.
- D9 — deferred: `arch:drift --json --out` writes markdown (recorded as debt). Dismissed: regex matching cost (measured 0.0001 ms/path at 20,000 disowned roots).
- D10 — CI on the merged head failed: `exclude` also erased the owned→ignored edge, so the `disowned` bucket read 0. The pattern moved to `doNotFollow`, which skips the same files at gathering and keeps that edge to be counted. Imports between ignored files are never parsed, so are not counted.

## Outcomes & Retrospective
2026-12-13: both phases implemented. Measured in ai-organiser (fe26731e, 4 GB heap, the 124-file incremental set, new extract run from a mirror resolving its node_modules): exit 0 in 24 s, 1696/1702 eligible files cruised, 5708 edges (before: heap out). `arch:drift` on this repo with the index 1 commit behind: `UNMEASURED reason=index-behind`, exit 3.

## Idempotence and Recovery
Both phases are code plus tests; re-running is safe; `git revert` undoes. Resume: `node scripts/plan-record.mjs resume --plan docs/plans/arch-refresh-cruise-oom-drift-unmeasured.md`.

## 1. Context Summary
- Backend, JS (ESM) CLIs; synced to consumers.
- **Code Trace** (all at 1d364d28): `scripts/symbol-index/refresh.mjs:347` → `runExtractSummariseEmbed` → `scripts/symbol-index/extract.mjs:1097` `main` → `enumerateFilesWithOwnership` (`:1055`, returns `disowned`) → `extractGraphAndViolations` (`:672`) → `cruise(targets, cruiseOpts)` (`:739`), `cruiseOpts.exclude` (`:684`) is a fixed regex that knows nothing about ownership. Drift: `scripts/symbol-index/drift.mjs:229` `main` → `getActiveSnapshot` → `computeDriftScore` (`:266`) → `assessIndexFreshness` (`:421`, only warns on stderr) → `status=…score=…` (`:453`), exit 1 on RED. A failed refresh leaves a `refresh_runs` row `status='aborted'` (`scripts/lib/store/arch/refresh-runs.mjs:82`) that no reader consults.
- Neighbourhood considered: `assessIndexFreshness` (extend), `enumerateFilesWithOwnership` (reuse its `disowned` set), no existing latest-run reader besides `findStaleRunningRefresh` (running rows only; write a sibling).

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant D as drift.mjs
  participant S as store
  participant G as git
  D->>S: getActiveSnapshot + getLatestRefreshRun
  D->>G: assessIndexFreshness(index commit)
  alt latest refresh failed OR index not proven current
    D-->>D: UNMEASURED, no score RPC, exit 3
  else current
    D->>S: drift_score
    D-->>D: GREEN/AMBER/RED, exit 0/1
  end
```

- **Cruise options module** (#1, #3): the option building in `extractGraphAndViolations` (base excludes, optional `.dependency-cruiser.cjs` rule set) moves to `scripts/lib/symbol-index/cruise-options.mjs`, which adds the disowned pattern. `extract.mjs` is over the 1000-line ratchet, so it must shrink, not grow.
- **Disowned pattern**: each disowned path collapses to its highest ancestor directory that holds no owned file, else the file itself; the result is one anchored alternation `^(?:a|b)(?:/|$)`, regex-escaped, relative to the process cwd (the base dependency-cruiser reports sources in). Algorithm: a Set of every ancestor directory of every owned file; for each disowned path take the first ancestor not in the Set; dedupe in a Set — O(paths × depth), matcher length bounded by the disowned list. `ownedFiles` is the **whole** ownership walk (every extension, minus disowned; tracked-but-ignored files are owned), not the extension-filtered eligible list. Files under the walker's `SKIP_DIRS` are not walked; their build/vendor names are already excluded from the cruise or are not this repo's source. Paths are forward-slash. No disowned set outside a git checkout (materialised or non-git tree) ⇒ unchanged options; in a checkout ⇒ no cruise (D6).
- **Measurability verdict** (#5, #11): pure `assessDriftMeasurability({freshness, latestRun, activeRefreshId, now})` → `{measured:true}` | `{measured:false, reason, detail}`; reasons `last-refresh-failed`, `refresh-state-unknown`, `index-behind`, `index-off-branch`, `index-freshness-unknown`. Fails closed: an unreadable refresh history is unmeasured.
  Decision table (latest run = `SELECT … FROM refresh_runs WHERE repo_id=$1 ORDER BY started_at DESC, id DESC LIMIT 1`; first matching row wins):

  | latest run | index freshness | result |
  |---|---|---|
  | query error | any | `refresh-state-unknown` |
  | none, although a snapshot is active | any | `refresh-state-unknown` |
  | id = active snapshot | — | fall through to freshness |
  | other id, `aborted` | any | `last-refresh-failed` |
  | other id, `running`, stale | any | `last-refresh-failed` |
  | other id, `running`, live | — | fall through |
  | other id, `published` or any other status | — | fall through (the pointer is what the score reads) |
  | — | `current` | measured |
  | — | `behind` / `off-branch` / `unknown` | `index-behind` / `index-off-branch` / `index-freshness-unknown` |

  Freshness cases, against the D3 tip: equal → current; index ancestor of tip → behind (including index = origin tip while local main is ahead); ahead or diverged → off-branch; shallow and not equal, commit absent, git failure, no default branch → unknown.
- **UNMEASURED output**: stderr `arch:drift: status=UNMEASURED reason=…` with no score; stdout/`--out` a short report with the reason and the remedy and no figure; `--json` `{status:'UNMEASURED', measured:false, reason, detail, refreshId, freshness, store}` with no `drift` key. Exit 3.
- `assessIndexFreshness`: choose the tip per D3; the equality check runs before the shallow-clone check (equality needs no history, so a shallow CI checkout at the tip is current; in a shallow clone the local-ahead ancestry that cannot be proved leaves origin as the tip).

### Right-sizing
- Band-aid: warning line beside the score (exists, failed); `--max-old-space-size`.
- Over-built: a measurement-state table, a configurable staleness tolerance, a custom import-graph walker.
- Chosen: one exclude pattern from data already in hand; one pure verdict before the score.

## 6. Sustainability Notes
Assumes dependency-cruiser keeps reporting sources relative to its cwd and accepting a long `exclude` alternation; a test drives the real `cruise` so a change shows up. The verdict's reason set is closed and extensible by one branch.

## 7. File-Level Plan
- `scripts/lib/symbol-index/cruise-options.mjs` (create): `disownedPattern({disowned, ownedFiles, repoRoot, cwd})`, `buildCruiseOptions({repoRoot, disowned, ownedFiles, log})`.
- `scripts/symbol-index/extract.mjs` (modify): use it; pass the universe walk's files as `ownedFiles`; the D6 guard (`disowned: null` from a degraded walk + `<repoRoot>/.git` ⇒ skip the cruise, `outcome: failed` coverage).
- Drift consumers, inventoried 2026-12-13: `scripts/maintenance-checks.mjs` (any non-zero = failed check; exit 3 already documented there as unmeasured). No workflow or script in ai-organiser or wine-cellar-app parses `drift.mjs` output (wine's scoped check reads the store itself). No change needed.
- `drift.mjs` `main(deps)` takes the store functions and git runner as injectable defaults, so the entry point is testable without a database.
- `scripts/symbol-index/drift.mjs` (modify): verdict, unmeasured output, exit 3, docblock exit codes.
- `scripts/symbol-index/refresh-publish-guard.mjs` (modify): `assessIndexFreshness` changes.
- `scripts/lib/store/arch/refresh-runs.mjs` (modify): `getLatestRefreshRun(repoId)` → `{ok:true, run|null}` | `{ok:false, error}`.
- `tests/cruise-options.test.mjs` (create), `tests/drift-unmeasured.test.mjs` (create), `tests/refresh-publish-guard.test.mjs` (modify).
- Sync closure: the new lib module is reached by import from `extract.mjs`; confirm the relocation and consumer-ref gates list it.
- `.file-size-baseline.json` (modify, shrink), `docs/plans/README.md` (regenerate).

## 8. Risk & Trade-off Register
- Drift is unmeasured on a repo whose default branch cannot be resolved (same repos the publish guard already refuses).
- A commit that only touches docs makes the index "behind". Accepted: proving irrelevance needs a diff policy; the remedy is one incremental refresh.
- Large tracked generated files are still parsed by the cruise. Not this report; unchanged.

## 9. Testing Strategy
Proof plan:
- Cruise: a temp git repo with an ignored, untracked file under `scripts/`; run the **real** `cruise` with the built options; pass = the ignored file is not parsed, a tracked file is present; red before the change (module missing ⇒ assert first against the current fixed options to see the ignored module listed). Unit: collapse, escaping, tracked-but-ignored kept, null disowned; degraded ownership in a checkout skips the cruise, outside one does not.
- Heap: rerun extract on ai-organiser at fe26731e at 4 GB (read-only, run from this worktree with cwd there); pass = exit 0; report peak figures.
- Drift: the decision table row by row (including null/malformed heartbeat); each freshness case; entry-point tests through `main(deps)` for text, `--json` and `--out`: exit 3, streams carry no score figure, `computeDriftScore` never called.
- Stress: 20,000 interleaved owned/disowned paths build and drive the real `cruise`; report time and heap.
- `getLatestRefreshRun`: query error ⇒ `{ok:false}`, never `run:null`.
