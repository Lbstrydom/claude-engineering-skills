# Plan: a repo's own skip list for the duplicate-code check

- **Status**: Approved (GPT 3 rounds, Gemini 2 rounds; last Gemini finding, `--path` for EOL filters, applied by hand)
- **Scope**: backend (audit Wave 5 duplication detector, consumer-facing config)
- **Created**: 2026-12-21
- **Author session**: CES Coordinator
- **Target domain(s)**: `audit-orchestration`, `arch-memory`
- ⚠ **Cross-domain work**: the detector (`audit-orchestration`) reads the corpus loader (`arch-memory`). No new edge: the detector already imports it.

## 0. Living record

- **Goal**: a repo can name files the duplicate-code check skips, each with a written reason. A skipped file is reported as "skipped by rule", never as an unreadable gap.
- **Why now**: AIO's `src/i18n/en.ts` is 525 KB of translation strings with 0 functions, over the 500 KB read limit. Every AIO audit whose change has a candidate therefore reads `Duplication: UNMEASURED`, so the word stops meaning anything there. Louis chose a declared skip over raising the limit (2026-12-21).
- **Decided**: the limit is not raised. CES's two built-in lists stay as they are. `arch:drift` is not touched.
- **Open**: none.
- **Resume from**: §7 file list, then §9 proof plan.

## 1. Context and code trace

All citations are at `f7fdc878c`.

- `scripts/lib/audit/duplication-detector.mjs:31 (f7fdc878c)`: `includePath = (p) => !isDuplicationQueryExcluded(p) && !isDriftPathExempt(p)` is the one filter. Both lists are hard-coded in CES and apply to every repo.
- `scripts/lib/audit/duplication-detector.mjs:102 (f7fdc878c)` and `:136`: the filter goes to `loadFileSymbols` for each changed file, and to `loadSymbols` for the whole-repo walk.
- `scripts/lib/symbol-index/lookalike-corpus.mjs:211 (f7fdc878c)`: `if (!SOURCE_EXT_RE.test(rel) || !includePath(rel)) return { status: 'excluded' }`. The filter is checked **before** the size check, so a filtered file is never read and can never become a `too-large` gap.
- `scripts/lib/symbol-index/file-admission.mjs:19 (f7fdc878c)`: `MAX_FILE_BYTES = 500 * 1024`. This is unchanged.
- `scripts/lib/audit/duplication-pass.mjs:28 (f7fdc878c)`: `coverageGapText` turns `coverage.gaps` into the UNMEASURED reason. `excluded` appears in no message at all.
- `arch:drift` (`scripts/symbol-index/drift.mjs`) reads the indexed snapshot from the store and the `.audit-loop/duplicate-copies.json` list. It never calls the detector or `includePath`. **A skip added here cannot change what `arch:drift` sees.** That is the boundary that keeps the new-copies rule intact.
- `.audit-loop/duplicate-copies.json` and `.audit-loop/domain-map.json` are committed in each consumer and are not synced (the sync path map, `scripts/lib/sync-path-map.mjs`, lists no such destination). A new `.audit-loop/` file is consumer-owned in the same way.

**Neighbourhood considered** (`get-neighbourhood`, coverage verified): `includePath` in `duplication-detector.mjs` is a `precedent` (`above-floor-standout`). It is the place to extend, not a reason for a sibling. Everything else is `review`. The glob matcher reused is `globMatch` in `scripts/lib/glob-match.mjs:24` (supports `?`, folds backslashes), not a new one.

**Security incidents**: INC-001 (symlink-blind path classifier) is in the neighbourhood. A skip only ever *removes* files from what the detector reads and sends, so it cannot widen egress. Matching is lexical on the repo-relative path the walker already produced, after the walker's own realpath checks.

## 1.5 Dependent operations

None: it is one read of one file at the start of a detector run, with no writes.

## 2. Proposed architecture

**The file**: `.audit-loop/duplication-skip.json`, committed by the consumer.

```json
{
  "schemaVersion": 1,
  "skip": [
    { "path": "src/i18n/*.ts", "reason": "Translation string tables: one object literal per language, no functions to compare; en.ts is over the 500 KB read limit." }
  ]
}
```

**The module**: `scripts/lib/audit/duplication-skip.mjs`, with two exports.

- `loadDuplicationSkipRules(repoRoot)` reads and validates the file and returns `{ rules, problems }`. The full input contract:
  - **Absent**: only a read error with code `ENOENT` means "no file", giving no rules and no problem. Any other read failure (`EISDIR`, `EACCES`, …) gives no rules plus a problem naming the code.
  - **Bounded read**: `lstat` the path first, which never opens it. Anything that is not a regular file is refused before any open: a FIFO, device, directory or symlink. Then open with `O_RDONLY | O_NONBLOCK` (where the platform defines it), `fstat` the handle and refuse it again if it is no longer a regular file, which catches a swap between the two calls. Read at most 64 KB + 1 byte and close the handle in `finally`. A read that returns 64 KB + 1 bytes is over the limit, so a file that grows during the read is still caught.
  - **File**: larger than 64 KB, unparseable JSON, a root that is not an object, `schemaVersion !== 1`, or `skip` not an array: each gives no rules plus one problem.
  - **Entry**: it must be an object with a string `path` and a string `reason`. Otherwise it records a problem that names its index (and, by atomic validation below, the whole file applies no rule).
  - **Reason**: trimmed, it must be at least 10 characters.
  - **Path**: backslashes are folded to `/` first, and the result must be at most 200 characters with no character in `\p{Cc}`, `\p{Cf}`, U+2028 or U+2029. Refused, each with a problem: a leading `/`, a drive letter (`^[A-Za-z]:`), an empty segment, any `.` or `..` segment, and a pattern with no literal segment, where every segment is only `*`/`**`/`?` (`**`, `**/*`, `*`, `*/**`). Such a pattern would skip whole trees by accident.
  - **Count**: at most 50 rules.
  - **Validation is atomic.** Every problem in the file is collected and reported. If there is **any** problem (one bad entry, or 51 rules), **no rule is applied**, and the wave runs exactly as if the file were absent, with its gaps still gaps. A half-valid file never takes effect, so "a malformed file skips nothing" holds without exception.
- `createSkipMatcher(rules)` returns `{ matches(rel), hits() }`. `matches` folds backslashes and tests each rule with `globMatch`, recording `rel` in that rule's own `Set` on a match. `hits()` returns `[{path, reason, files: sorted[]}]`. Memory is bounded by rules × files the walk offers, at most 50 × repo files, held for one run.

**Wiring (detector)**: `runDuplicationAnalysis` loads the rules once. `includePath` becomes `(p) => { const ruled = skip.matches(p); return base(p) && !ruled; }`, so the matcher sees every source path the walk offers, including ones the built-in lists already exclude. That is what makes staleness checkable (below). The accounting contract is exact:
- `excluded` (existing): what the loader reports, which is every file the filter or policy refused. It **includes** rule skips, and its meaning is now documented as "not read, by policy or by rule".
- `skipped` (new): the number of distinct paths a rule matched **and** the built-in filter admitted, i.e. files a rule actually took out. Overlapping rules and a file seen in both the changed-file loop and the repo walk count once, because it is a set of paths.
- `skipRules` (new): `hits()`, each rule with its full sorted file list.
- `skipProblems` (new): the loader's problems.
- `staleChecked` (new): `true` only when the repo walk ran and was not degraded. A run with no candidate returns before the walk, so its rules are reported as **not checked**, never as stale.
- `skipScope` (new): what the counts and lists cover. It is `'repo'` when the repo walk ran and was not degraded, `'repo-degraded'` when the walk ran degraded, and `'changed-files'` when the run stopped before the walk. `skipped` and `skipRules` are therefore **complete only for `'repo'`**. The other two scopes say what was seen, and the stderr line reads `(changed files only)` or `(walk degraded)`. No extra enumeration is added just to fill the count: a run with no candidate never reads the corpus, so a skip cannot have changed its result.
- `skipConfig` (new): the configuration's provenance:
  - `path`, plus `sha256` of the exact bytes read;
  - `gitState`, decided against **the exact bytes read**, not against a separate status query:
    - first `git ls-tree HEAD -- .audit-loop/duplication-skip.json`: a non-zero exit, as in no repo or no HEAD, means `'unknown'`; exit 0 with empty output means `'not-in-HEAD'`; exit 0 with a `blob` entry gives that blob's id;
    - `'committed'` when `git hash-object --stdin --path=.audit-loop/duplication-skip.json` of the bytes read gives that same id. `--path` applies the repo's clean and EOL filters, so a CRLF checkout under `core.autocrlf=true` (the Git for Windows default) still reads as committed;
    - `'differs-from-HEAD'` when HEAD has the path but the ids differ (edited, staged or not);
    - `'not-in-HEAD'` when HEAD has no such path (untracked, ignored or newly added);
    - `'unknown'` when either git call fails;
    - `'absent'` when there is no file.

  The detector already audits the **working tree**, not a commit (it reads live files), so the skip list is read from the same tree as the code it filters. The stderr lines depend on the state:
  - `absent` and `committed`: none;
  - `differs-from-HEAD`: `skip list differs from the last commit: these rules are not committed yet`;
  - `not-in-HEAD`: `skip list is not in the last commit: these rules are not committed yet`;
  - `unknown`: `skip list commit state could not be checked`.

  The result JSON records the state and the hash of the bytes used.

**Wiring (pass)**:
- The summary line names the count: `Duplication: clean … (2 files skipped by .audit-loop/duplication-skip.json)`.
- stderr gets one line per rule: `skip rule "src/i18n/*.ts": 2 file(s) — src/i18n/en.ts, src/i18n/types.ts`. It shows at most 5 names followed by `… and N more (full list in the result JSON)`, so a shortened list never reads as complete.
- Each loader problem prints `Duplication: skip list — <problem>`.
- When `staleChecked`, a rule with no files prints `skip rule "<path>" matched no source file`. None of these lines fails anything.
- The result JSON carries `skipRules` in full under the wave's coverage, together with `skipScope`. The structured record is therefore exactly as complete as its scope says, even where stderr is shortened.
- Every pattern and filename in a stderr line goes through one renderer, `renderDiagnosticValue`. It wraps the value in double quotes and writes every character in `\p{Cc}` (C0, DEL and C1, including U+0085), `\p{Cf}` (formatting characters, including directional overrides), U+2028, U+2029, `"` and `\` as an escape, with `\u` followed by 4 hex digits for the non-printing ones. A repo filename therefore cannot split or forge a log line. JSON keeps the raw values. The loader refuses the same character classes in a pattern.

**What a skip can and cannot do**:
- It **can** stop a declared file being read by the audit's duplicate-code check.
- It **cannot** change `arch:drift`'s inputs, the `duplicate-copies.json` list, the size limit, or any other wave. `arch:drift` is **unaffected** by this change. That is the only claim made here: whether `arch:drift` catches a given copy depends on its own index coverage, which this plan neither changes nor re-proves.
- Every added rule is a committed change to one named file, with its reason in the diff, and the audit names the files it skipped in every run. A skip that hides a real copy is visible in review.

```mermaid
graph LR
  F[".audit-loop/duplication-skip.json"] --> L[loadDuplicationSkipRules]
  L --> M[createSkipMatcher]
  M --> I[includePath in detector]
  I --> C1[loadFileSymbols: changed files]
  I --> C2[loadSymbols: repo walk]
  M --> R[coverage.skipped and skipRules]
  R --> S[pass summary and stderr]
  D["arch:drift (store snapshot)"] -.-> X[not affected]
```

**Principles**: #1 single responsibility (the loader validates and the matcher matches); #4 one source of truth (one file, one matcher, and `globMatch` reused); #9 fail safe (a bad file skips nothing, which is the honest side, and says why); #12 observability (every skip is named in the run output).

## 6. Sustainability and right-sizing

- **Band-aid**: raising `MAX_FILE_BYTES` or hard-coding `src/i18n/` in CES. The first must be raised again as `en.ts` grows (147 commits in 60 days) and widens the read for every repo. The second is CES guessing a consumer's layout.
- **Over-engineered**: putting the skip into `duplicate-copies.json` with ratchet logic, per-rule expiry dates, or a review gate that blocks a PR adding a rule.
- **Chosen**: one consumer-owned file with a required reason, matched by the existing glob helper. It is visible in the run output and limited by construction to the audit's duplicate-code check. It answers the one current requirement, and the visibility answers the "hidden copies" concern without a new gate.
- **Manual vs scripted**: rules are written by hand. There is no generator, because a reason must be a human judgement.

## 7. Files

| File | Change |
|---|---|
| `scripts/lib/audit/duplication-skip.mjs` | (create) loader and matcher |
| `scripts/lib/audit/duplication-detector.mjs` | (modify) load rules, extend `includePath`, report in `coverage` |
| `scripts/lib/audit/duplication-pass.mjs` | (modify) summary wording, stderr for problems and stale rules |
| `tests/duplication-skip.test.mjs` | (create) loader validation, matcher, refusals |
| `tests/duplication-detector.test.mjs` | (modify) an oversized file under a rule is skipped, not a gap |
| `docs/reference/consumer-repo-layout.md` | (modify) document the file in the consumer `.audit-loop/` list |

The AIO entry (`src/i18n/*.ts`) lands in AIO after the CES change is merged and synced. It is not part of this PR.

## 8. Risks

- **A skip hides a real copy.** Mitigated: the reason is required, the file is committed, every run names what was skipped, and `arch:drift` is unaffected.
- **A too-broad pattern skips a whole tree.** Patterns with no literal segment are refused, and the run prints each rule's file count and names. **Accepted risk**: a broad pattern that has a literal segment (`src/**`) is allowed. Refusing it would need a policy on what counts as "too broad" that no current requirement asks for. The per-rule count in every run is what makes it visible.
- **A malformed file skips nothing.** That is honest (gaps stay gaps), and the problem is printed.

## 9. Testing and proof plan

**Proof oracle**: on AIO's folder-browser case (`995774b8` base), the detector reports `coverage.gaps === 0`, `coverage.skipped === 2` (`en.ts`, `types.ts`) and the AIO pair is still found and judged. Without the file it reports `gaps === 1`, `skipped === 0`. Both runs are captured in the PR.

**Tests** (red before, green after):
1. **Loader**:
   - Absent file (ENOENT) gives no rules and no problem.
   - A directory in place of the file, and an over-64 KB file, each give a problem and no rules.
   - Each of these gives a named problem: bad JSON; a root that is an array or `null`; a wrong version; `skip` not an array; an entry that is a string; a `path` that is a number; a whitespace-only reason; a 9-character reason; `/abs`; `C:/x`; `a/../b`; `a//b`; `./a`; `**`; `**/*`; `*`; a 201-character path; 51 rules (the whole file rejected, zero rules applied).
   - A valid file with a backslash path gives the folded rule.
2. **Matcher**:
   - `src/i18n/*.ts` matches `src/i18n/en.ts` and `src\i18n\en.ts`, but not `src/i18n/sub/x.ts` or `src/i18nx/en.ts`.
   - When two overlapping rules match one file, each rule lists it, and the detector counts it once.
3. **Detector accounting**:
   - An oversized file under a rule is `skipped`, not a gap, and the wave is not UNMEASURED. The control is that the same file without the rule is a gap.
   - A file that is both changed and in the walk counts once.
   - A file matched by a rule but already excluded by a built-in list is not counted in `skipped`, but it does count as a hit for staleness.
4. **Detector reach**: a changed function in a skipped file is never a candidate, and a skipped file is never in the corpus a probe is compared against.
5. **Staleness**:
   - A run with no candidate reports `staleChecked: false` and prints no stale line.
   - A degraded walk reports `staleChecked: false`.
   - A full walk where a rule matched nothing prints the stale line.
6. **Provenance and scope**:
   - A temp git repo gives each state from the exact bytes read: committed gives `committed`; edited, or edited and staged, gives `differs-from-HEAD`; untracked, ignored, or added but not committed gives `not-in-HEAD`; a `git` that fails gives `unknown`.
   - Under `core.autocrlf=true`, a committed file checked out with CRLF still gives `committed`.
   - Each state prints its own line, or none for `committed` and `absent`.
   - `sha256` matches the bytes read.
   - A no-candidate run reports `skipScope: 'changed-files'`; a degraded walk, `'repo-degraded'`.
   - A directory or symlink at the path gives a problem. On POSIX, a FIFO is refused by the `lstat` check, in a subprocess with a 10 s timeout so a regression fails rather than hangs. A 64 KB + 1 byte file is refused.
   - **Atomic validation**: a file with 2 good rules and 1 bad one applies 0 rules, and the oversized file stays a gap. The same holds for 51 good rules.
7. **Rendering**: a filename containing `\n`, ESC, U+0085, U+2028 or U+202E appears escaped on one stderr line and raw in JSON. A pattern containing any of these is refused by the loader.
8. **Pass output**:
   - With two rules and 7 matched files, stderr shows each rule, 5 names then `… and 2 more`.
   - The result JSON holds all 7 names.
   - The summary count equals `skipped`.
