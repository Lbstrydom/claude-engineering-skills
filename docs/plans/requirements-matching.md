# Plan: Requirements ledger — match rules by meaning, choose audit rules by relevance

- **Date**: 2026-12-15
- **Status**: Complete (2026-12-16; step 4 was carried out by `docs/plans/rules-in-audits.md`)
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`; CLI + library, no UI)
- **Target domain(s)**: `requirements`, `audit-orchestration`, `brainstorm`, `tests`
- **Depends on**: none. Extends `docs/plans/requirements-layer.md`.
- **Debt row**: b3be17977d0c. Louis approved steps 1-3 on 2026-12-15 with a $50 cap on model spend for building, testing and the trial. Step 4 (refresh the whole ledger, or shrink it) is his decision, on the trial's numbers.

Neighbourhood considered (arch memory, 2026-12-15): `getRequirementsContext` banded `precedent`; `extractRequirements`, `mergeRequirements`, `reconcile` banded `review`. All four are the functions this plan changes: **extend**, no sibling.

## 1. Context

Measured 2026-12-15 on the ledger at 34d62d5a (4,292 entries). Ten reviewers read every entry grouped by file; one batch was read twice, blind.

| Finding | Figure |
|---|---|
| Groups that store one rule more than once | 820 (822 pairs); 800 have only `inferred-only` copies |
| Duplicate pairs the current matcher's 0.6 word overlap reaches | 61 of 822 |
| Word overlap at 0.3 | finds 82%, and 48% of what it matches is not a duplicate |
| Best one-to-one TF-IDF match (cosine >= 0.6) | finds 67%, 63% of matches correct |
| Second blind reader on 63 duplicate pairs | 57 same; 6 "covers" or "overlaps"; 0 unrelated |
| Recent main commits whose in-scope rules exceed the 6,000-token rubric | 5 of 44; 25 of 44 if the 800 were enforced |

**Code trace** (34d62d5a): `cmdExtract` (`scripts/requirements.mjs:86`) calls `extractRequirements` (`scripts/lib/requirements/extract.mjs:349`), which reads the files N times and calls `mergeRequirements` (`:77`). A rule's `seenInRuns` is the number of reads whose wording reached 0.6 Jaccard. `statusFor` (`scripts/lib/requirements/ledger.mjs:106`) makes `seenInRuns < 2` `inferred-only`. `getRequirementsContext` (`scripts/lib/requirements/context.mjs:61`) enforces `active` rules only. So two readings of one rule, worded differently, become two rules that are never enforced.

`reconcile` (`ledger.mjs:138`) uses the same 0.6 word overlap to recognise a reworded rule on a refresh. When it fails, the refreshed rule gets a new id and its history is lost.

Other defects found on this path:
- `getRequirementsContext` cuts the block at the budget with `block.slice` and only writes `[truncated]`. Order is ledger id order, so which rules survive is arbitrary, and no caller is told.
- `cmdExtract` calls the unbatched `classifyGaps`, whose limit is a few hundred rules; above it every gap degrades. `classifyGapsBatched` exists and is not used here.
- `reconcile` looks up `overrides[cand.id]`, not the frozen id. A human override keyed by the frozen id is dropped when the rule is reworded, although `OverridesSchema` says the key is the frozen id.

## 2. Design

```mermaid
graph LR
  F[source files] --> R1[read 1]
  F --> R2[read 2]
  R1 --> P[pairRequirements per file]
  R2 --> P
  P --> M[mergeRequirements]
  M --> W[pair candidates with prior entries]
  L[ledger.json] --> W
  W --> C[candidates.json + rewords]
  C --> REC[reconcile, pure]
  REC --> L
  L --> CTX[selectRubric: rank, fit, report omitted]
  CTX --> A[audit and brainstorm prompts]
```

### 2.1 Step 1: choose the rules an audit gets

In `context.mjs`, a pure `selectRubric({ rules, targets, importedByTargets, budgetTokens })` returns `{ shown, omitted }`. `importedByTargets` is the set the function already builds from `parseImports` and `resolveSpecifier`; a file that cannot be read or a language those do not parse adds nothing to it, as today, so its rules are simply out of scope, not mis-ranked.

1. **Rank** each in-scope active rule: (0) its provenance or `appliesTo` names a changed file exactly; (1) a glob in `appliesTo` matches a changed file; (2) it governs a file that a changed file imports. Today all three are equal.
2. **Within a rank, take one rule per governing file in turn**, so a file with 98 rules cannot crowd out the others. Within a file: `checkable` first, then `REQUIREMENT_KINDS` order (security first), then id. No clock, no randomness.
3. **Fit**: take whole rules in that order while they fit. Stop at the first that does not fit; never cut a rule's text.
4. **Report**: the block says `N in-scope rule(s) not shown (budget): <file> xN, …`. The return value gains `shownCount`, `omitted: [{id, file, rank}]`. All three consumers (code audit, plan audit, `/brainstorm` policy context) print the count on stderr. `inScopeCount` keeps its meaning. The audit result JSON gains `_requirementsRubric: { inScope, shown, omitted }`, next to the existing `_pathRules`, so a saved round says whether its reviewer got every rule.
5. **Render by file**: a `### <file>` heading, then `- [id · kind] assertion`. The repeated `(governs: …)` list is about a third of today's tokens. Each rule is assigned to exactly one file: the first, in path order, of the files that gave it its best rank. Its other governed paths and globs stay on its line as `(also: a, b, +N)`, so a wider scope is never silently narrowed to the heading. Every governed path or pattern that covers a **changed** file is always named (a pattern as the pattern, not as the list of files it matches); only the others are limited to three and counted as `+N`.

**Budget.** Tokens are counted with `estimateTokens`, as today. The omitted line has a fixed maximum size: the total, the five files with most omitted rules, then `and N more file(s)`, each path clipped to 120 characters. The header and that maximum are reserved before fitting, so the final block never exceeds the budget. A budget too small for even one rule yields the header and the total only. The index of other rules comes last: left out entirely when any in-scope rule was omitted, otherwise in full if it fits the remainder, else as the per-kind summary if that fits. The 6,000-token budget does not change.

### 2.2 Step 2: match by meaning

New `scripts/lib/requirements/pairing.mjs`:

- `pairRequirements({ groups, call })`. A group is `{ key, left: [{assertion, anchor}], right: [...] }`, all from one file. One LLM call covers several small groups, at most 120 assertions. A group with more than 60 on either side is cut into chunks of 60 and every left chunk meets every right chunk, so no pair becomes unreachable. Assertions are at most 500 characters and anchors are clipped to 200, which bounds the input; The model returns **at most one relation per left entry**, its closest match, so a call returns at most 120 short rows (about 3,000 tokens) under a 16,000-token output cap that leaves room for reasoning. On a refresh the prior entries are the left list, which is what lets several priors point at one candidate. A truncated answer counts as failed, and the call is halved once before it falls back. The model returns, per group, `{ l, r, relation }` with relation `same | contains | overlap`, using list positions, never ids.
- **Only `same` merges.** `contains` and `overlap` are counted for the trial and change nothing.
- **Checked in code, not trusted**: positions in range; `relation` in the enum; and a `same` pair is refused when both texts contain numbers and share none. A negation check was measured and rejected: 35% of true duplicates differ in a "not" or "never" ("must not X" against "must do Y rather than X").
- **Read-to-read pairing is one-to-one.** If the model pairs one rule twice, the first pair stands and the rest are dropped and counted.
- **A failed call is not "no duplicates".** After the halved retry, that group falls back to today's word-overlap rule, and the output records `pairing: { groups, fallbackGroups, sameCount, containsCount, overlapCount, refusedNumbers, usage }`. `extract` prints the fallback count as a warning.
- `call` is injected, so every rule above is tested without a provider. Production uses `callOpenAI` and a sentinel model; §4 decides which.

**Merge.** `mergeRequirements(runResults, totalRuns, { samePairs })` stays synchronous and pure. `extractRequirements` works left to right: it pairs the clusters so far with the next read, collects those pairs, and calls `mergeRequirements` **once** at the end with every read and all the pairs. Run indices are therefore never collapsed, and a rule seen in reads 1 and 2 but not 3 keeps `seenInRuns: 2`. Without `samePairs` the behaviour is unchanged, which is the fallback. The survivor's text is the longest one within the 200-character limit (the first read on a tie, or when none fits), because most disputed matches are one rule stated with more or less detail: the fuller text loses nothing. Text decides the id, so this choice is deterministic for given reads.

**Refresh.** `extract` already holds the lock and spends money, so it also pairs **every** new candidate, including those with an exact or alias match, with the covered files' prior entries that have no exact or alias match. One candidate may match several priors; one prior goes to at most one candidate. It writes `rewords: [{ candidateId, priors: [{ id, assertion }] }]` to `candidates.json`. `reconcile` stays pure and provider-free:
- `priors` may name several entries, because the ledger holds duplicates today. The candidate takes one frozen id: an exact or alias match first, then `active`, then `needs-review`, then the lowest id. The others are recorded in the existing `identityAliases` map as aliases of it, so a refresh removes existing duplicates without hand edits. Existing aliases that pointed at a folded id are repointed. This drops nothing that survives today: an in-scope prior that no candidate matches already leaves the ledger on a refresh. Every fold is printed with both texts and both ids, and the ledger is committed, so the PR diff is the review and git the undo.
- `seenInRuns` and `confidence` remain high-water marks across all matched priors. Two once-seen copies do **not** add up to two.
- A reword is used only if the prior is still in the ledger **with the same assertion** that was paired. Otherwise it is ignored with a warning and that candidate uses today's path. Status and overrides are read fresh under the reconcile lock, so a change to those between the two commands is honoured.
- If two candidates claim one prior, the first keeps it and the other is `needs-review`, as an ambiguous split is today.
- **Overrides are resolved through the aliases.** `reconcile` first maps every key in `overrides.json` through the updated `identityAliases` to its frozen id, then looks up by frozen id, for refreshed and retained entries alike. So a decision keyed by a folded id still applies on every later refresh. Keys that resolve to one id merge when they agree or set different fields; accept against reject, or two different edited texts, stops `reconcile` before it writes and names the ids.

`CandidatesFileSchema` gains optional `rewords` and `pairing`; an older file still parses.

`cmdExtract` switches to `classifyGapsBatched`.

### 2.3 Right-sizing

- **Band-aid**: lower the 0.6 threshold, or merge today's 820 groups by hand. The table in §1 rules out the first. 3,445 of 4,292 entries cite a file changed since the August extraction, and the next one would recreate the duplicates.
- **Over-built**: embeddings plus a vector index, a cross-file rule graph, a review UI for pairs.
- **Chosen**: one model call per small group of files at the two places that already compare rules. It serves a current need: 800 rules probably found twice and not enforced.

## 3. Security

Assertions and anchors were produced from bodies already passed through `redactSecrets`, and they went to the same provider in the gap pass. Pairing sends no source code and reads no source file. Because ledger entries can also be old or hand-edited, the pairing call applies the same two guards as extraction rather than relying on their origin: a group whose file `isPathSensitive` refuses is never sent and uses the word-overlap fallback, and every assertion and anchor passes through `redactSecrets` first. The fixture is built from the ledger, which is already public, through the same two guards. The assertions are data inside a JSON block, and the model's only output that is used is positions and an enum.

## 4. Proving it

**Test set.** The review verdicts, committed as `tests/fixtures/requirements-pairing/labels.json` (ids, assertions, anchors, relations; no model output text beyond the reviewers' short reasons). Batches 0-4 are for tuning the prompt; 5-9 are held out and run once, on the chosen model. Each `same` pair is split across the two lists, so every labelled pair is findable and is in the denominator (the one group of three contributes its cross-list pairs). Every other entry gets a side from a seeded hash, so `contains`, `overlap` and unrelated entries act as distractors. Results carry counts and a 95% interval.

`scripts/requirements-pairing-eval.mjs` runs the production `pairRequirements` on it and prints found, correct and cost. It has `--split tune|holdout`, `--model`, and a required `--max-usd`. Before each call it reserves an upper bound (estimated input plus the full output cap at the model's listed price) and stops if spend plus that bound passes the limit; an unpriced model is refused. `extract` prints its measured cost, which it does not do today. The operator keeps one running total against the $50 across evals and the trial, and splits the trial into tranches of 10 files. A tranche starts only if its upper bound (calls, times estimated input plus full output cap, including one retry each) fits the remainder.

**Pass marks on the held-out half:**

| Measure | Pass |
|---|---|
| Matches that are true duplicates | at least 90% |
| Duplicate pairs found | at least 80% |
| Word-overlap baseline on the same split | reported beside it |

The labels are one reader's and that reader agreed with a second on 57 of 63. So every `same` the model returns that the labels call something else is read by a person or a separate reviewer before the 90% is judged, and both the raw and the reviewed figure are reported. Cross-file pairs (including the 37 where two pieces of code must each obey a rule) are never offered to the model, because groups are per file.

**Model**: compare the sentinel used for extraction with the cheaper tier on the tuning half. Take the cheaper one if it meets both marks there; otherwise the extraction sentinel. The prompt and the model are then frozen before the held-out run.

**Tests** (same commit as the code): selection order, the one-per-file rotation, budget never exceeded, omitted counts exact, no rule text cut; pairing range/enum/number guards, one-to-one, failed call falls back and is counted; merge with and without pairs; `reconcile` collapsing two priors into one with aliases, no added `seenInRuns`, override by frozen id, an override keyed by a folded id surviving two refreshes, conflicting overrides refused, missing or changed prior ignored; three reads with a rule in two of them.

**Step 1 measure**: replay the 44 commits. Pass: no commit loses a rule without a notice, and no rank-0 rule is omitted while a rank-2 rule is shown. Report the same with the 800 groups enforced.

## 5. Trial (step 3)

About 30 changed files, chosen by seeded sample from the 414 changed covered files, stratified by current rule count. In a throwaway worktree:

1. Extract and reconcile those files with the new code. Report duplicates left (a reviewer reads the result), rules confirmed by both reads, ids kept, and the actual cost per file.
2. Take past commits that touched those files and have adjudicated audit findings. Audit each twice, same model and same diff: with the refreshed rules and without any. Repeat one arm on a subset first to measure run-to-run variation. Report accepted findings that only the "with" arm found, against that variation.

The result is a write-up in `docs/research/` and a proposal for step 4. The trial ledger is not merged.

## 6. Sustainability

- If a later model pairs worse, the eval script shows it on the same labels before a swap.
- The label set describes the ledger of 2026-12-15. It tests the matcher, not the code the rules describe, so it does not go stale when files change.
- Extension point: `call` is the only provider seam.

## 7. Files

- `scripts/lib/requirements/context.mjs` (modify): `selectRubric`, render by file, omitted report.
- `scripts/lib/requirements/pairing.mjs` (create): prompt, guards, batching, fallback signal.
- `scripts/lib/requirements/extract.mjs` (modify): fold reads through pairing; `samePairs` in the merge.
- `scripts/lib/requirements/ledger.mjs` (modify): `rewords` in `reconcile`; override by frozen id.
- `scripts/lib/requirements/schema.mjs` (modify): `rewords`, `pairing`.
- `scripts/requirements.mjs` (modify): pair with priors, batched gaps, print pairing counts.
- `scripts/lib/audit/round-context.mjs`, `scripts/openai-audit.mjs`, `scripts/lib/brainstorm/policy-context.mjs` (modify): print the omitted count.
- `scripts/requirements-pairing-eval.mjs` (create).
- `tests/requirements-pairing.test.mjs`, `tests/fixtures/requirements-pairing/labels.json` (create); `tests/requirements-context.test.mjs`, `tests/requirements-extract.test.mjs`, `tests/requirements-ledger.test.mjs`, `tests/requirements-cli-wiring.test.mjs` (modify).
- `skills/audit-code/references/round-recipes.md`, `.requirements/README.md` (modify): describe selection and pairing.

### 7b. Implementation phases

**Phase 1 — selection**: rank, rotate, fit, report. Files: scripts/lib/requirements/context.mjs (modify), scripts/lib/audit/round-context.mjs (modify), scripts/openai-audit.mjs (modify), scripts/lib/brainstorm/policy-context.mjs (modify), tests/requirements-context.test.mjs (modify), skills/audit-code/references/round-recipes.md (modify)

**Phase 2 — pairing and merge**: the matcher, the read-to-read merge and the eval. Files: scripts/lib/requirements/pairing.mjs (create), scripts/lib/requirements/extract.mjs (modify), scripts/requirements-pairing-eval.mjs (create), tests/requirements-pairing.test.mjs (create), tests/fixtures/requirements-pairing/labels.json (create), tests/requirements-extract.test.mjs (modify)

**Phase 3 — refresh**: rewords through `candidates.json` into `reconcile`. Files: scripts/lib/requirements/ledger.mjs (modify), scripts/lib/requirements/schema.mjs (modify), scripts/requirements.mjs (modify), tests/requirements-ledger.test.mjs (modify), tests/requirements-cli-wiring.test.mjs (modify), .requirements/README.md (modify)

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run plans:index`, `npm run bundle:deps`, `npm run guards:preflight`.

## 8. Risks

| Risk | Mitigation |
|---|---|
| A wrong match hides a distinct rule | 90% mark on held-out labels; only `same` merges; the number guard; `contains` never merges |
| More confirmed rules overflow the audit prompt | Phase 1 lands in the same PR and is measured with the 800 enforced |
| A provider outage looks like "no duplicates" | Fallback is recorded and printed, never silent |
| A refresh drops a human decision | Override lookup by frozen id, with a test |

## 9. Acceptance criteria

- Both held-out pass marks met, with raw and reviewed figures in the PR.
- The 44-commit replay meets the §4 step 1 measure.
- With no provider key, `reconcile`, `index`, `render` and the audit context behave as before.
- Committed `ledger.json` is unchanged by this PR.
