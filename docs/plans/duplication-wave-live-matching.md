# Plan: Duplication wave compares live code, not stored summaries
- **Date**: 2026-12-20
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (js-ts) — principle set: `engineering-principles.md`
- **Target domain(s)**: `audit-orchestration` (review and findings), `arch-memory` (the shared search core), `shared-lib` (the pragma). All edges are already declared.

## Progress
- [x] (2026-12-20) Causes measured on the stored findings; matching options compared on one labelled sample
- [x] (2026-12-20) Plan audit: 2 GPT rounds (7 HIGH then 1 HIGH, all accepted); Gemini approved, its two
  points folded in. Round 3 on the shared-core change: 2 accepted as clarifications, 1 dismissed by GPT on rebuttal
- [x] (2026-12-20) Phase 1 — live corpus and similarity
- [x] (2026-12-20) Phase 2 — detector, reviewer and failure handling
- [x] (2026-12-20) First fresh sample: two fixed rules applied (D8, D9), so a second one gives the final figures
- [x] (2026-12-20) Second fresh sample, known copies, planted copies, cost (Outcomes)
- [x] (2026-12-20) Main merged in; code audit rounds 1 and 2 done, accepted findings fixed and committed; sample 2 and the known copies
  selected again on the final code
- [ ] Gemini final review, pull request

**Stopping point**: next is the Gemini final review (round 1 not started) over the diff against `origin/main`, then preflight, push and the
pull request. The pull request must not be merged until Louis decides whether about 80% is good enough to go live. The audit session id is
in `.audit/lookalike-sid.txt` and the drafted description in `.claude/tmp/pr-body.md` (both local, not committed).

## Surprises & Discoveries
- Most false findings were not bad similarity. They were *moved* code: the store's index still held the old copy.
- Stored vectors assumed to be "name only" (summary now null) failed their control (same-name pairs scored 0.90 median, not 1.0), so that measurement was discarded.

- Summary embeddings were better than expected once both sides have a summary, so accuracy is not the reason to leave them (D2).

## Decision Log
- D1 — compare against the working tree, parsed on the spot. Rejected: refreshing the index before each audit (a full
  extraction did not finish in 10 minutes here, costs summaries and vectors, and still needs a provider).
- D2 — code overlap plus name similarity selects pairs, the LLM judges them. Rejected: summarising each changed function so both
  sides embed like texts. On the 56 labelled live pairs where both sides have a stored summary vector it is **as accurate**: at 0.85
  it keeps 35 of 38 real and 7 of 18 false pairs, against 34 and 6 for the chosen rule. It loses on the rest: it still compares with
  an old index (cause 1), still needs a store and a provider (cause 5), and its cutoff shifts with the model. Rejected: code overlap
  alone (35 of 77 real pairs).
- D3 — no per-repo calibration. Overlap ratios do not depend on an embedding model, and the same rule selects a similar share
  of functions in all four repos.
- D4 — an unreviewed pair is not a finding unless the two bodies are near-identical.

- D5 — one search core with parameters, shared with `arch:drift` (Louis, 2026-12-20). Drift does not use it yet: its rule is exact
  copies against a list (`docs/plans/drift-new-copies-rule.md` §2.6). So only options the audit needs exist, plus "compare everything
  with everything", which is the same call with the corpus as probes.
- D6 — test files stay in scope for code review; `arch:drift` leaves them out (decided 2026-12-20). The search reads top-level
  functions and classes, so in tests it sees shared helpers, not test cases, and it must never be extended to callbacks inside
  `it`/`test`. Repeated test cases often help the reader; a copied helper means a fix can miss the other test. Fixed in advance: if
  test pairs fall below 90% worth acting on in the fresh sample, or are too few to tell, test-to-test pairs show identical copies only.
- D7 — size and display limits agreed by Louis (2026-12-20): similar pairs need 6 lines on each side, at most 10 matches are shown and
  the rest are counted. The line limit costs recall on the old sample, where many real pairs are shorter; the figures are in Outcomes.
- D8 — two test files show identical copies only (2026-12-20). On the first fresh sample 30 of 37 similar test pairs the reviewer kept
  were worth acting on (81%), under the 90% fixed in D6. They are no longer selected, so they cost no reviewer call either.
- D9 — an identical pair with production code needs 45 tokens on each side, not 25 (2026-12-20). At 25, 20 of 42 were worth acting on;
  the rest (19 of 42 with unsure labels as no) were mostly one-line type guards and path helpers. The reviewer may not clear an identical copy, so size is the only control.
- D10 — the 6-line limit stays for similar pairs (2026-12-20). Of the 4-5 line pairs the reviewer kept, 21 of 25 were worth acting on
  (84%; production 10 of 13, test 11 of 12; 18 of 25 with unsure labels as no), under the 90% fixed before labelling.
- D11 — `isCopyEligiblePath` (the drift rule's path filter) is not reused: it drops test files, and the review keeps a test that copies
  production code (shown first) and identical test helpers. Both use `isTestFile`, so there is one definition of a test file. The review
  still treats `examples/` as production code, which drift leaves out; changing that would be another rule change after the sample.
- D12 — no third sample after the audit fixes (2026-12-20): they moved 34 pairs of sample 2, none of them shown (Outcomes).

## Outcomes & Retrospective
All figures measured 2026-12-20 on landed commits of four repos, labelled by one reader. Brackets are 95% intervals. A label marked
"unsure" counts as *not worth acting on*, as written in the labelling rules beforehand; the looser count, with unsure pairs as the
reader leaned, is given beside it.

**Share worth acting on** (target 90%), each sample separately. Samples 1a and 1b are the same 40 commits per repo: 1a was labelled
before the reviewer ran, 1b after it with its decisions hidden. Sample 2 is the 60 commits before those, without any pair seen earlier,
labelled with decisions hidden (43 shown similar, 7 shown identical, 50 of the dropped ones). Only sample 2 measures the shipped rules.

| Shown pairs | 1a | 1b | 2 (shipped rules) |
|---|---|---|---|
| Production, similar | 5/5 | 20/26 | 34/43 = 79% [65-89] (looser 39/43 = 91%) |
| Production, identical | 4/9 | 15/33 | 3/3 |
| **Production, all** | 9/14 | 35/59 | **37/46 = 80% [67-89]** (looser 42/46 = 91% [80-97]) |
| Test to test, similar | 6/7 | 24/30 | not shown (D8) |
| Test to test, identical | - | 4/4 | 4/4 |

**The 90% target is not met by the written rule.** Per repo, sample 2 production, looser count: CES 10/12, wine 4/4, ai-organiser 18/20,
storyline 10/10. 46 pairs involve 40 different targets, so they are not fully independent. One of 50 dropped pairs was worth acting on.
No rule was changed after this sample. At most 8 pairs were shown for one commit, so the display limit of 10 cut nothing.

**After code audit round 1** the second sample was selected again with the fixed code, on the same commits: 724 pairs became 692. The 33
that left all had names that differ only in an ending, word order, an underscore or case, and overlap of 0.13 or less; the reviewer had
dropped every one. One new pair came in (equal name, overlap 0.03) and was not put to the reviewer. All shown pairs are still selected, so the table above was not redrawn. The round 2 fixes
changed nothing further.

**Known copies caught** is low. Of the 55 real duplicates in the old sample the search selects 13 and 6 are reported:

| Why the other 49 are missed | Pairs |
|---|---|
| 6-line limit (15 of them test to test) | 28 |
| Dropped by the reviewer | 7 |
| Not alike enough for the rule | 6 |
| Similar test pair, identical only (D8) | 5 |
| Identical test pair under 6 lines | 2 |
| 45-token minimum (D9) | 1 |
| Three matches per function; 10 shown | 0 |

Production only (28 production pairs and 3 of a test copying production): 12 of 31 selected, 5 reported. Missed: 6-line limit 13,
dropped by the reviewer 7, not alike enough 5, 45-token minimum 1. The audit fixes left all 55 search results as they were; the
reviewer was not run again.

Of the 7 the reviewer dropped, most are copies in separate browser and server code, or helpers it calls boilerplate. Raising the
three-per-function limit would catch none of these 55. Of 97 moved functions, 1 is still selected, because its old copy still exists.

**Planted copies** (about 90 functions per repo, four repos, through the shipped search): exact 382 of 382, renamed 382 of 382, edited
313 of 342, renamed and edited 271 of 342. Measured on the fixed code with the exact function source planted; an earlier run planted
excerpts with stray lines around the function and gave 366 of 373 for the first two.

**Failures**: none in 276 replayed commits and 10 reviewer runs; before, 19 of 144 runs lost the reviewer and reported every pair.
Of the 169 sample-2 commits, 19 went past a search limit and would say `unmeasured`.

**Cost** of the search (whole detector, files treated as new):

| Changed functions | This repo | wine |
|---|---|---|
| 40 | 14 s, 647 MB | 18 s, 748 MB |
| 150 | 15 s, 623 MB | 18 s, 747 MB |
| 300 | 13 s, 537 MB | 20 s, 821 MB |

Paid reviewer calls for all measurements: about $2.73. Review costs $0.001 to $0.002 per pair.

## Idempotence and Recovery
Code-only change: no migration, no store write, no consumer sync. Revert the commits to undo.

## 1. Context Summary

### Findings (all figures measured 2026-12-20, read-only, on the CES store and local git)

Sample: 251 stored near-duplicate findings = 222 distinct pairs. Each pair's code was rebuilt at the audited tree, or at the
commit that landed it, and labelled by reading it: 55 real duplicates, 22 real but one-statement helpers, 35 not duplicates,
97 moved code, 13 not recoverable. One reader labelled them, so treat the labels as a judgement, not a ground truth.

| # | Cause | Evidence | Status |
|---|---|---|---|
| 1 | **Old index.** A function moved to a new file is matched to its own former copy. | 97 of 209 recoverable pairs (46%); 33 of the 52 distinct dismissed pairs. | Proven |
| 2 | **Unreviewed pairs are reported.** When the reviewer call fails, every candidate becomes a MEDIUM finding. | 53 of 251 findings have no reviewer rationale; they come from 19 of 144 runs and never mix with reviewed ones. Of the unreviewed live pairs, 27 of 35 are not duplicates. One logged cause is a provider 429; the rest are not recorded. | Effect proven, most triggers unknown |
| 3 | **Unlike texts are compared.** The index embeds kind, name and summary; the changed function embeds kind and name, because `extract.mjs` emits `purposeSummary: null`. | Code path confirmed. Effect: the score cannot tell real from false (AUC 0.56 over 112 live pairs, 0.5 = chance). | Mismatch proven; its share of the poor score is inferred |
| 4 | **Wrappers are called duplicates.** A command that calls a store function scores high against it. | 12 of 35 false pairs call each other; 1 of 77 real ones does. | Proven |
| 5 | **The check often does not run.** Crashes: index and session on different embedding providers, provider 429, `fetch failed`. Skips: over 40 changed functions, over 30 files. | 70 stored failures; local logs show mostly provider mismatch (41 of the 47 real log lines), then 429 and network. ai-organiser and storyline have **no** stored near-duplicate finding, ever. `ad8fdb9b` (2026-11-28) turned the mismatch into a visible skip, which explains the December drop but not the missing check. | Proven |

Cutoff question: 0.85 is wrong for every repo, not just for some. Stored detector scores for real and false pairs both sit in
0.85–0.97. Exact copies score below 0.85 against each other in the index in 10 of 48 ai-organiser pairs and 4 of 36 storyline
pairs, against 1 of 29 here and 3 of 185 in wine, so the same number also means different things per model.

### Options on the same sample

| Selector | Real pairs caught (of 77) | False pairs passed (of 35) | Seeds: exact / renamed / edited / both |
|---|---|---|---|
| Stored score (today) | all by construction (the sample is its own output) | 35 | not measured: needs paid embedding calls |
| Code overlap >= 0.6 | 35 | 3 | 100 / 99+ / 71–83 / 61–80 |
| Code overlap >= 0.5, or similar name with overlap >= 0.15, or same uncommon name | **71** | 12 | **100 / 100 / 97+ / 78–89** |

Seeds: 100 functions per repo in four repos. The six misses are the same job written differently under a different name.
The twelve false pairs still go to the reviewer. Selected share of random functions: 47–56% across the four repos.

### Code Trace (pinned to `4f074b87`)
`runDuplicationPass` `scripts/lib/audit/duplication-pass.mjs:49` → `runDuplicationAnalysis`
`scripts/lib/audit/duplication-detector.mjs` (store lookup, extraction subprocess, embed, RPC, `driftSimDup`) →
`formatCandidatesForPrompt` `scripts/lib/audit/duplication-report.mjs` → `safeCallGPT` → `mapBouncerDecisionsToFindings` or, on
failure, `deriveFindingsFromDuplicationReport`. Wave states are read by `unmeasuredWaves` in `scripts/lib/coverage-format.mjs`.

**Neighbourhood considered**: coverage verified; every record is in `duplication-detector.mjs` itself and bands `review`. Reused:
`enumerateFilesWithOwnership`, `admitFile`, `readAdmittedSource`, `signatureHash`, `resolveAndClassify`, `isThinDelegate`, `PRAGMA_RE`, `gitShowFileAtRevision`, `waveRecord`.

**Incident considered**: INC-001 (symlink into a sensitive target).

## 2. Proposed Architecture

```mermaid
graph LR
  Pass[duplication-pass] --> Det[duplication-detector]
  Det --> Search[lookalike-search: score, select]
  Det --> Corpus[lookalike-corpus: list, parse]
  Det --> Pragma[duplicate-justification-pragma]
  Pass --> Rev[duplication-review: checks, batches]
  Rev --> LLM[reviewer, passed in]
  Pass --> Rep[duplication-report: findings]
```

**Interfaces**

| Function | Where | Returns |
|---|---|---|
| `loadSymbols({repoRoot, includePath})`, `parseSymbols(path, text)` | `scripts/lib/symbol-index/lookalike-corpus.mjs` | `{symbols, excluded, gaps, degraded}` |
| `findLookalikes({probes, corpus, options, skipPair})`, `scorePair(a, b, weights)` | `scripts/lib/symbol-index/lookalike-search.mjs` | `{pairs, omitted}`; a pair is `{id, a, b, shape, words, name, overlap, identical}` |
| `reviewPairs(pairs, {repoRoot, callReviewer, batchSize})` | `scripts/lib/audit/duplication-review.mjs` | `{kept, dropped, refused, unreviewed, calls, usage}` |

The first two know nothing about audits, scores, exit codes or an LLM. Git attribution stays in the detector and turning results into
findings stays in `duplication-report.mjs`. `includePath` is built from the two exclusion lists that exist: `isDuplicationQueryExcluded`
and `isDriftPathExempt`. Test files are recognised by `isTestFile` in `path-classifiers.mjs`, the only definition.

1. **Corpus = the working tree.** `enumerateFilesWithOwnership` lists owned files (git answers ownership); `admitFile` then
   decides each one **before it is opened**: containment, real path, sensitive class, extension, 500 KB, and `readAdmittedSource`
   reads exactly the file that was admitted. Parse in-process with the
   `ts` that `ts-morph` ships, imported on use. Top-level functions, function-valued variables and classes, as the index does; thin
   delegates skipped. A file with syntax errors counts as not parsed. Measured cost: 14 s here, 18 s in wine for 40 changed functions, under 1 GB.
   A file refused by policy (sensitive, extension, outside the repo) or deleted is an exclusion. A file too large, unreadable or
   not parsed is a **gap**: the wave is `unmeasured` with the count, whichever side of the comparison it was on.
2. **Changed functions** still come from git, and the caller's scope rules stay as they are (null scope = all, empty = none,
   untracked = added, rename carries its old path, injected analysis bypasses git). Base content comes through
   `gitShowFileAtRevision`, parsed by the same function; `BAD_REVISION` means no base side, any other error fails the scan; an
   unsafe base revision is refused first. A sensitive old path of a renamed file is never read and counts as a gap. No temp directory, subprocess, store, snapshot or embedding. A function is a candidate
   when it has no base symbol of the same name and kind, or that symbol's `signatureHash` (which covers the body) differs.
3. **Similarity** of two symbols of the same kind, from source text:

   | Part | Definition |
   |---|---|
   | tokens | leaf tokens of the parsed symbol, comments dropped, its own name removed. A name bound inside it (parameter, variable, destructured) becomes `v`; a property `.name`; any other identifier `I`; strings `S`; numbers `N`; regexes `R` |
   | *shape* | Jaccard over the set of 4-token runs |
   | *words* | Jaccard over non-bound identifiers, property names, strings under 40 characters, numbers and regexes, each weighted `ln(1 + symbols / symbols containing it)` |
   | *name* | 1 when equal, else the same weighted Jaccard over lower-cased camelCase parts with a plain plural/-ed/-ing ending removed |
   | *overlap* | the larger of shape and words; an empty set on either side scores 0 |

   Select when overlap >= 0.5, or name >= 0.5 and overlap >= 0.15, or the names are equal and at most 15 symbols carry it.
   Never select a pair with different names where one calls the other. Order by overlap, then name, then path and symbol.
   Two symbols are *identical* when their full token sequences match with bound names numbered by first appearance (so `a - b` is not `b - a`) and **every string, number, regex
   and outside name kept as written**, so two checks for different roles are not identical; that pair scores 1 on every part, however
   small. The numbers are default options of the search, not settings. A pair whose name is below 0.5 can only qualify at overlap 0.5, so a
   pair whose sizes rule that out is skipped without scoring.
   **Size**: a similar pair needs 6 lines on each side.
4. **Budgets, all visible.** At most **10 matches are shown** per review, in this order: a test that copies production code instead of
   importing it, then production pairs, then test-helper pairs; identical before similar in each. The summary says how many were
   cut, and the result JSON lists them. The limits below bound the search itself. They are options of the search with these defaults, so a whole-repo caller gets the same bounds, the same
   fixed order and the same `omitted` counts, and raises them if it wants more. At most 300 changed functions are compared, and the strongest 60 pairs go to the reviewer, best 3
   per function and after justified pairs are removed, each unordered pair once. A function or pair past a limit is counted in the wave's summary, and the wave is
   `unmeasured` when what was left out could be a real copy: any uncompared function, any pair past 60, or a fourth or later match
   with overlap >= 0.5. It never skips the whole check. The 30-file and 40-function limits and their two settings go.
5. **Reviewer** decides each pair by id (a hash of both symbol keys). Excerpts come from the text captured at parse time, so an
   edit during the scan cannot shift them, and keep the 3000-character limit. Pairs go in batches of 15, so at most four calls; the
   existing exact-id validation runs per batch. A full batch is at most 90,000 characters (about 25,000 tokens) and 15 short decisions
   (about 2,000 tokens); `computePassLimits` sizes the output from the batch, and a truncated reply is a failed batch. The prompt adds the observed false classes: one calls or wraps the other; same
   name, different job; boilerplate such as argument parsing or `main`; copies that cannot share a module. Kept pairs of one
   changed function become one finding, at the highest severity, naming the others. Dropped pairs (ids, paths, names, rationale, no
   code) go into the audit's result JSON so wrong drops can be measured.
   *Identical* pairs never go to the reviewer, because it may not clear a copy. At 45 tokens and up (6 lines for two test files) they
   become MEDIUM findings; smaller ones are left out by that size rule.
   Two test files are compared for identical copies only (D8). The advice is to move the helper to the shared test helpers, with its own test.
   *One copy edited*: when the base version had overlap >= 0.85 with the match and the new one has less, the pair is marked, and
   the reviewer is asked whether the other copy needs the same change. This covers pairs the current code still selects; a former
   copy that no longer qualifies is not reported.
6. **Reviewer failed** (call failed, or missing, duplicate or unknown ids) applies to that batch only. Its pairs with overlap
   >= 0.85 and at least 25 tokens each become MEDIUM findings. One control finding, `REVIEWER_FAILED`, states that the check is
   incomplete and how many pairs were not reviewed, and the wave is `errored`. So the gap still blocks, as one entry and not as a guess per pair.
7. **Detector failed**: the finding and wave reason carry a code from a closed list (`GIT_SHOW_FAILED`, `PARSER_UNAVAILABLE`,
   `ENUMERATION_FAILED`, `INTERNAL`). When several outcomes hold at once the order is `errored`, `unmeasured`, `completed`, and the reason lists every count.
   The finding keeps its `DUPLICATION_DETECTOR_FAILED:` prefix. Messages and paths stay in stderr.
8. **Pragma**: read only in `duplicate-justification-pragma.mjs`, by its own line and distance rules; two pragmas on one function justify nothing. A pair is justified when a pragma on **either** side names the
   other's file and symbol; it is then suppressed, unless one copy was just edited (item 5). Other pairs of that function are still
   reviewed. If the target no longer exists in the working tree the pragma is reported as orphaned. If it exists but is not a match,
   nothing is reported. Today that last case is also "orphaned", which an old index causes by itself.

**Invariants this changes** (`.requirements/ledger.json`, refreshed by its own job after merge): `REQ-safety-2014aa79` and
`REQ-safety-9ac764a9` (one finding per unreviewed candidate → item 6), `REQ-correctness-92e77d9a` (snapshot embedding model → none
used), `REQ-behavioural-36bdfc26` (a pragma suppresses its pair, not its whole function), and the store, cap and temp-file entries for the detector. Every other duplication invariant stays and keeps its test.

**Security Considerations (INC-001)**: `admitFile` resolves the real path before any read, so a symlink into a sensitive target never
enters the corpus; both paths of a pair still pass `resolveAndClassify` before an excerpt is built, and `scanEgressPayload` still
refuses secret-shaped excerpts. Corpus text stays in the process. `readAdmittedSource` re-checks the open file, which closes the
swap between check and read.

**Execution model**: changed files and their base first; stop there when no changed function exists, so a docs-only or comment-only
audit never parses the repo. Then list → parse → select → review, serial. Reviewer calls and their tokens are summed over batches,
failed ones included. No writes, so nothing to roll back.

**Right-sizing** — *Band-aid*: raise 0.85, or drop the fallback. *Over-built*: a persistent token index, per-repo calibration,
embeddings as a second selector. *Chosen*: parse on each audit, because it fits in seconds and removes causes 1, 3 and 5 together.

## 6. Sustainability Notes
- Assumes a repo parses in seconds (measured to 6,042 files). A far larger repo would need a parse cache keyed by blob id.
- `driftSimDup` stays: `arch:drift` uses it and is out of scope.

## 7. File-Level Plan
**Phase 1 — live corpus and similarity**: pure modules with their tests. Files: `scripts/lib/symbol-index/lookalike-corpus.mjs`
(create), `scripts/lib/symbol-index/lookalike-search.mjs` (create), `tests/lookalike-corpus.test.mjs` (create),
`tests/lookalike-search.test.mjs` (create)

**Phase 2 — detector, reviewer and failure handling**: Files: `scripts/lib/audit/duplication-detector.mjs` (modify),
`scripts/lib/audit/duplication-review.mjs` (create), `scripts/lib/duplicate-justification-pragma.mjs` (modify),
`scripts/lib/audit/duplication-report.mjs` (modify), `scripts/lib/audit/duplication-pass.mjs` (modify),
`scripts/lib/prompt-seeds.mjs` (modify), `scripts/lib/config.mjs` (modify), `tests/duplication-detector.test.mjs` (modify),
`tests/duplication-report.test.mjs` (modify), `tests/duplication-egress.test.mjs` (modify),
`tests/duplication-pipeline.test.mjs` (modify), `tests/duplication-pass.test.mjs` (modify),
`tests/duplication-bouncer-mapping.test.mjs` (delete, replaced by the next one), `tests/duplication-review.test.mjs` (create), `tests/audit-wave-usage-accounting.test.mjs` (modify), `tests/audit-wave-skipped-reporting.test.mjs` (modify),
`tests/embed-provenance.test.mjs` (modify), `skills/audit-code/references/duplication-wave.md` (modify),
`docs/reference/skill-roster.md` (modify)

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run plans:index`, `npm run guards:preflight`.

## 8. Risk & Trade-off Register
- The labelled sample was used to choose the cutoffs, so it cannot also prove them. A fresh sample from all four repos, labelled before
  the reviewer sees it, gives the final figures. The 122 findings nobody judged are not treated as false.
- A duplicate with neither similar code nor similar name is missed (6 of 77). Embeddings found those six, but only beside a score
  that could not separate real from false.
- More pairs reach the reviewer: about one per changed function, capped at 60 (four calls).
- The sample is the old matcher's output, so it over-represents similar names. The seeds cover the renamed case.
- Deferred: languages other than JS/TS, which the wave has never covered and still reports as ineligible.

## 9. Testing Strategy
**Proof plan**
- *Moved code is not reported* — red test: a function moved between two files of a temp git repo; fails on today's code path when the
  lookup returns the old copy. Pass: no candidate.
- *Copies are found* — exact, renamed, edited and same-name seeds against a small corpus, with unrelated functions as negative controls.
- *A wrapper is not selected* — pair where one calls the other; control: the same pair without the call is selected.
- *An unreviewed pair is not reported* — one of two batches fails: its near-identical pair reported, its similar pair not, one control
  finding with the count, wave `errored`; the other batch's decisions kept. Same for missing, duplicate and unknown ids.
- *Limits and gaps are visible* — too many pairs, too many functions, an oversized file and an unreadable file each give `unmeasured`
  with the number; a strong fourth match too; a gap together with a failed batch gives `errored` naming both; a repo with no other symbols gives clean.
- *Pragma* — either side suppresses that pair only; an edited near-identical copy is reviewed despite it; a missing target is orphaned.
- *Whole repo against itself* — corpus as probes gives each unordered pair once, and past the limits `omitted` says how many.
- *Identical copies* — score 1.0 even for a one-line body; functions that differ only in a string, number or regex are not identical; 45+ tokens reported without the reviewer; a dropped pair reaches the result JSON.
- *The shipped rule is the measured rule* — fixed pairs with expected scores and order; the labelled sample gives the counts above.
- *Size and order* — a 5-line similar pair is left out, a 6-line one kept; 12 matches show 10 in the stated order and report 2 cut.
- *Cost* — time and memory at 40, 150 and 300 changed functions in two repos, recorded in Outcomes.
- *No wasted work* — a change with no changed function never lists the repo; multi-batch usage equals the sum of the calls.
- *No provider or store needed* — the detector runs with no database or key variables set; a source check that it imports neither.
- *Failure reason is useful and safe* — each code reachable; an error message holding a path or key never reaches the finding.
- *Symlink into a sensitive target is never read* — existing egress tests kept, plus one for the corpus.
- *Figures* — the labelled sample is re-run through the shipped modules: share worth acting on (target 90%), real pairs caught, seeds
  caught, failures. Sample and scripts stay outside this public repo because they hold private code.

## 11. Execution Clustering
- **Cluster A** — Phases 1-2 — fix-gate: final
  - Coupling: the detector is the only caller of the two new modules, so they are audited together.
- **Final gate**: consolidated Gemini review over the union diff.
