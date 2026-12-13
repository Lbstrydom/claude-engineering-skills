# Model Swap-In Evaluation Harness — Operational Reference

> Moved from AGENTS.md (2026-07-13 sprawl trim) — this holds the full
> operational depth; AGENTS.md keeps the invariants + pointer, per the
> progressive-disclosure policy. Design + prior-art trace:
> [`docs/plans/model-swap-eval-harness.md`](../plans/model-swap-eval-harness.md).
> First real verdict:
> [`docs/research/experiment-3-model-swap-glm-vs-gpt.md`](../research/experiment-3-model-swap-glm-vs-gpt.md).

A standing, repeatable test suite (`scripts/lib/model-eval/`) for evaluating a
candidate LLM release for the **auditor** role (currently GPT) or the
**adjudicator** role (currently Gemini) — "is this new model worth switching
to?" with the same rigor as the completed audit-effectiveness research.
Reuses existing assets rather than rebuilding: the `known-defects.json`
ground-truth corpus, a forked blinded cross-family judge protocol
(`scripts/lib/model-eval/blind-judge.mjs` — a sibling of, not an extraction
from, the live `solo-control-audit.mjs` experiment), the $/KD cost formula,
`model-resolver.mjs`'s sentinel system, and the shadow-final-review A/B's
pre-registered stopping rule.

## Cold-arm comparisons run on solo-control, not model-eval — and why

Experiment 5 (docs/plans/reviewer-cost-value-experiment.md) compares the
production audit apparatus against several **cold, un-audited** arms —
Claude Sonnet solo, Claude Opus solo, and DeepSeek V4.1 Flash x3 union —
reviewing the same diff bare, with no GPT/Gemini layer at all. That is NOT
this harness: `model-eval-{auditor,adjudicator}.mjs` answers "is candidate
model X, playing the SAME role an existing pipeline stage already plays
(auditor or adjudicator), worth switching to?" against the `known-defects.json`
oracle-matching corpus. Exp-5's question is different in kind — "does a cold
review from ANY model (no pipeline stage at all) rival the multi-model
apparatus?" — and its corpus, recipient-authorization model, and adjudication
rubric are all exp-5-specific (a blind human sheet, not oracle matching).

Reusing this harness for that question would silently assume oracle-matching
recall is a valid instrument for a "no pipeline" comparison, which the
harness's own §"Screen-tier oracle matching has a real ceiling" section
already says it is not. `scripts/solo-control-audit.mjs` (`run`/`apparatus`
subcommands) is the standing instrument for cold-arm comparisons instead —
see `docs/research/runbooks/solo-control-experiment.md`.

## Playbook — "a new model just shipped, is it worth switching to?"

**Start here.** This is the standing answer, written 2026-07-26 so the next swap
is a one-sitting job rather than a fresh design exercise. Decided via a
`/brainstorm --debate` round (GPT-5.6 + Gemini-pro both conceded the key point);
rationale in §"Why synchronous" below.

**Rule 0 — a model swap is SYNCHRONOUS. Never open a window for it.** Run it,
adjudicate it, and record the verdict in one sitting. Do not build a collector,
do not add a toggle, do not "let it gather data for a few weeks". Four of this
repo's five evaluation subsystems died exactly there.

### Step 1 — pick the role, because the epistemics differ

| The candidate would replace… | Role | Command | Scoring |
|---|---|---|---|
| GPT, generating audit findings | `auditor` | `node scripts/model-eval-auditor.mjs --candidate <spec> --tier promotion` | Oracle — `known-defects.json` ground truth |
| Gemini, the final-review gate | `adjudicator` | `node scripts/model-eval-adjudicator.mjs --candidate <spec> --tier promotion` | Oracle (Tier C) or live shadow (Tier A/B) |
| The Stage-1 cheap triager | `auditor`, screen tier | `--tier screen` | Oracle, single-shot |
| A `/brainstorm` or `/plan` partner | *not the harness* | see §"Brainstorm/plan roles" | Blinded judge — relative preference, no ground truth |

**Do not unify these two scoring modes.** The oracle asks a partly-objective
question ("did it find the known bug?"); the blinded judge asks a
comparative-preference one ("which output is better?"). A shared `score: number`
would silently license invalid comparisons between them. One CLI per role,
sharing only plumbing, is deliberate.

### Step 2 — read the result with the recall ceiling in mind

`recall` is a **floor constraint, not the deciding metric** — the oracle credits
only the one curated defect per case, so a good model that finds a *different*
real bug scores 0. The verdict rides on **false-positive rate and cost**; that
is what actually decided GLM-5.2 vs GPT-5.6. Before believing any low recall,
read the raw per-case extraction output.

**Where it is:** every run, on every tier, persists its raw per-case outputs to
`.audit/model-eval/<runId>.raw.json` whether or not `--out` is passed (gitignored,
never committed; the path is in the summary line and `rawOutputsPath` in the
`--out` JSON). Tier C holds `{candidate, baseline?}` extractions; Tier A/B holds
`{cases: [{kdId, candidateFindings, baselineFindings, gradings}]}`. A run with
nothing to keep writes `perCaseOutputs: null` so the absence is visible.
Separately, since 2026-10-01, with `--out <file>`: any Tier C run
(`screen`, or `promotion` that fell to Tier C) writes `perCaseOutputs` there —
`{candidate: [...]}` for screen, `{candidate, baseline}` for promotion — one
entry per KD: `kdId`, the extracted `file` + `description`, `expectedFiles`,
`requiredRetry`, and that call's `usage` (`usageStatus`, tokens, `costUsd`).
`cost: {totalUsd, byRow}` is priced from those calls; `totalUsd` is `null`, not
a partial sum, when any call was unpriced or reported no usage. Per-case text
goes to `--out` only — the store row's `evidence` is unchanged. Before this,
both were dropped and screen-tier `cost` was always `null`
(found in experiment 7, whose write-up was still on branch
`claude/upgrade-gpt-6-1-sol-01bb98` at time of writing). A consequence for
promotion verdicts: Tier C now hands `verdict.mjs` a real cost delta, so a
priced Tier C run no longer reads `inconclusive` with *"cost data
unavailable"* — that reason was false, the cost had simply not been captured.
Its verdict is still capped (`switch` → `manual_review_required`).

**GPT-vs-GPT promotion always falls to Tier C.** The baseline is arm A's
sentinel, **`latest-gpt`**, and `resolveEvaluationTier`
(`route-catalog.mjs`) refuses Tier A/B whenever candidate and baseline share an
`independenceGroup` — every GPT model does. So a GPT candidate is scored by the
single-shot Tier C extractor, never the 5-pass generation + blind judge, with
the ceiling §"Screen-tier oracle matching" describes. And if the candidate
**is** what `latest-gpt` currently resolves to, the run would compare the model
with itself, so it is **refused** before any store write or provider call
(`candidate_is_baseline`, exit 2, naming both refs); name a different candidate.

**Identical scores are not a verdict.** When two or more arms (a promotion run's
candidate and baseline, or every ok arm of a `--manifest` run) score the same
recall and false-positive rate, the summary line says `UNDISTINGUISHABLE` with
the arm and case counts and the output carries `comparison`. The stored verdict is
unchanged; read the raw outputs before concluding anything (experiment 7 scored
three models 0 / 1.0 on every arm).

**Running from a linked worktree** (`.claude/worktrees/<name>`, a pinned
fixture) needs no `--repo-roots` for this repo's own KDs since 2026-10-01: a
root matches a KD's `repo` by its own basename OR its main checkout's
(`--git-common-dir`). `--repo-roots` is still how you supply *other* repos'
checkouts.

### Step 3 — adjudicate in the same sitting

Anything needing a human call gets rendered as a worksheet, never raw JSON:

```bash
node scripts/cross-skill.mjs final-review-stats --repo <owner/repo> --worksheet
```

Grade it now. A queue left for later is a queue never graded — that is the
empirical record, not a prediction.

### Step 4 — write the verdict where it survives

Terminal verdict → **`docs/research/experiment-N-<topic>.md`**, committed. This
is not a new artifact category; it is an authored decision document, which is
why `experiment-3-model-swap-glm-vs-gpt.md` survived the 2026-07-14 database
wipe while every arm-eval DB row did not. Cite the corpus version, the commands
run, and the numbers. Volatile run bundles stay gitignored (Category A) — commit
the conclusion, not the transcript.

### Step 5 — grow the corpus, but never score against a moving oracle

The corpus is the only compounding asset here; every harness around it is cheap
and rewritable. So when a run surfaces genuine bugs that were not curated:

- **Append them** — a permanently frozen corpus lets the recall ceiling flatline
  as models improve.
- **Never credit them in the run that found them.** The discoverer would be
  helping define the oracle it is then scored against.
- **Re-run the incumbent against the new corpus version, same day.** Comparability
  comes from both models facing the same snapshot — not from freezing the data.
  Inference is cheap; curating real defects is what costs.
- Keep one small **frozen anchor subset** untouched by active evaluation, purely
  as rot-detection.

#### Growing and selecting the corpus (v4)

- **Mine, never label.** `node scripts/defect-harvest.mjs --roots <repo> [--rev <ref>] [--since N] --apply` writes candidates to
  `.audit/defect-candidates/<repo>-<rev12>.json` (gitignored). Every examined commit ends in one outcome (`candidate`,
  `candidate-unattributed` or `dropped:<reason>`), the run exits 3 if the outcomes do not reconcile with `git rev-list`, and the
  header records every input (rev, options, a digest of the curated set read from `git show <corpus-rev>:…`). The miner never
  writes `known-defects.json`; a human curates a candidate in by hand and adds `curation: {method: "human-review", reviewedIn, miner}`.
- **Suites.** `suite` is per entry: `detect` (default), `missed` (a commit our own audit cleared, `auditCleared`, later fixed) and
  `expect_clean` (`commit`, `files`, `rationale`; no pair, no rubric). `--suite` selects one; `invalidated` entries are never drawn.
- **Running `expect_clean`.** `node scripts/model-eval-auditor.mjs --candidate <spec> --tier screen --suite expect_clean --out <file>` runs
  the real 5-pass generation arm on each clean commit (the Tier-C extractor forces one defect per case, so it cannot answer "none")
  and scores it judge-free: a MEDIUM or HIGH finding on the case's files makes the case `flagged`, a failed generation is `failed`.
  The output is a REPORT (`flaggedRate` over measured cases, or `unmeasured`), carries the stamp, has no verdict and is never stored as a
  run. **`flagged` is not "false positive"**: on 2026-11-20, 11 of 11 cases were flagged while 1 of 107 findings was a false claim and 52 were
  real defects, so the rate measured the corpus's cleanliness. A `flagged` case carries `findings` (the MEDIUM+ ones that drove it: claim,
  risk, fix, evidence; secret-redacted) so it can be adjudicated without a re-run. It spends real money per case: pin the revision first
  (`npm run fixture:create`) and state a cap.
- **Adjudicating a report (offline, no spend).** Judge each kept finding REAL / NOT_A_DEFECT / WRONG / UNDETERMINED against the code at the case's
  commit: `{reportRunId, verdicts: [{kdId, pass, id, class, preExisting}]}` (`preExisting` is required on a REAL verdict; the verdict array in
  [expect-clean-adjudication-v2-2026-11-20.json](../experiments/audit-effectiveness/expect-clean-adjudication-v2-2026-11-20.json) is that array, to be wrapped with
  the run id of the report it was made for). Finding ids repeat across runs, so verdicts must be tied to the run (`reportRunId`, refused if it
  differs) or each carry a content `fingerprint` (`findingFingerprint`); otherwise the score is INCOMPLETE. Then
  `node scripts/model-eval-auditor.mjs --adjudicate-report <report.json> --adjudications <verdicts.json> --out <file>`. The result is
  `falseClaims` (WRONG), `realDefects` (REAL), `nits`, `notClean` (cases with a REAL defect) and `falseClaimRate` over judged findings. A
  finding with no verdict is never counted as anything: the result is INCOMPLETE (exit 3), and so is every other thing that would make the number a guess:
  a verdict matching no finding (orphaned) or made for a different finding under the same id (stale), an UNDETERMINED finding, a missing or duplicate finding
  id, a flagged case that kept no findings, and a source report that failed a case, stopped at its cap, or does not say whether it was complete.
  A candidate is judged on `falseClaims`; `realDefects` and `notClean` are statements about the corpus.
- **Re-curation.** An `expect_clean` entry may carry `adjudication: {verdict: "not-clean" | "clean-under-audit", date, source, realDefects: [...]}`
  (validated; `not-clean` must list its evidence). An entry is MARKED, never deleted, so history and stamps stay honest. Marking changes the
  corpus digest, so runs from before and after do not compare (`stampMismatch`), as for any corpus edit.
- **Subsets.** `--subset tiny|small|full`. `tiny` is the frozen anchor subset above: hand-listed, never re-drawn.
- **Stamp.** A run's evidence carries `suite`, `subset`, `corpusVersion`, `corpusDigest`, `corpusLoaderVersion` and
  `selection {seed, requestedN, selectedIds}`; two runs compare only when those match (`stampMismatch`).
- Legacy entries (the 18 present at v3) are exempt from `curation` only while their id, repo and both commits are unchanged.

### Brainstorm/plan roles

Not in this harness — they use the blinded-judge arm-eval framework
(`docs/plans/arm-eval-framework.md`), which is **deliberately switched off** as a
background collector. If you need this judgement, run it synchronously for the
decision at hand and write the verdict to `docs/research/`; do not re-enable
passive capture. Its 25 archived sessions in `docs/arm-eval/sessions/` survived
the wipe; its DB rows did not — same lesson as Step 4.

### Why synchronous (the reasoning, so it is not re-litigated)

A swap decision arises roughly quarterly. A quarterly decision does not need a
standing apparatus, and the apparatus is what generated every pathology: epoch
drift needs *elapsed time* between window-open and verdict; dormancy needs
nothing to force the sitting; the wipe only mattered because evidence sat in
mutable storage for months. Run it in one sitting and all three stop existing.

**The one legitimate exception** is a question about behaviour over live incoming
work — an *intervention*, not a model swap. Exactly two are open: the
tiered-pipeline architecture comparison, and the final-review second-gate A/B.
Those keep their shadows, and their window metrics are epoch-stamped
(`TIERED_SHADOW_CONTRACT_EPOCH`) so a stale row can never read green.
**Adding a sixth standing collector is the band-aid this playbook exists to
prevent.**

## Running an evaluation

- **Auditor role**: `node scripts/model-eval-auditor.mjs --candidate <spec> --tier screen|promotion`
  runs the candidate through `known-defects.json` via `structured-extractor.mjs`,
  scores with `deterministic-scorer.mjs`, decides via `verdict.mjs`.
- **Adjudicator role**: `node scripts/model-eval-adjudicator.mjs --candidate <spec> --tier screen|promotion`
  — Tier C (always available) scores the candidate as a structured T/F extractor
  against `getAdjudicatorGroundTruth()` (real, labeled `audit_findings` rows).
  Tier A/B (only when `route-catalog.mjs` judges the candidate/baseline
  genuinely independent model lineages) points `gemini-review.mjs`'s
  `FINAL_REVIEW_SHADOW` mechanism at the candidate for `minLiveShadowRuns`
  live runs (default 20) and finalizes via `finalize-shadow-eval.mjs`.
- Thresholds are versioned, conservative v0.1 bootstrap values
  (`scripts/lib/model-eval/config/{auditor,adjudicator}-thresholds.json`) —
  not yet empirically calibrated; a recalibration is a `version: 2` bump.
  **First real evidence they are miscalibrated (2026-09-07):** on a balanced
  10-row adjudicator sample the INCUMBENT (`gemini-pro-latest`) scored
  `F1 0.615` against a `minF1` floor of `0.95`. A floor the model already in
  production cannot clear rejects every candidate by construction.
- **Name a candidate with `{"kind":"pinned-model","value":"<id>"}`, not a
  sentinel, whenever you mean one specific model.** A sentinel resolves through
  a floating alias: a run launched for `gemini-3.8-flash` via `latest-flash`
  recorded `resolvedModel: "gemini-flash-latest"` (2026-09-07), which is both
  unreproducible and possibly not the model under test. An id absent from the
  live catalog degrades to `lineageStatus:'unknown'` and can never reach
  Tier A/B — unverified is not the same as trusted.

## Load-bearing invariants

- **Accepted false-negative direction**: a Tier-C-only run (e.g. a
  restricted-catalog Azure repo) can never emit `verdict:'switch'` —
  only `keep`/`inconclusive`/`manual_review_required`. Schema-enforced
  (`ThresholdConfigSchema`/`verdict.mjs`), not a convention to remember.
- **The oracle-matching recall ceiling** (below) means a low recall or an
  `inconclusive` verdict is NOT necessarily a model-quality signal — check
  the raw per-case extraction output before trusting it.
- **Tier C fallback does NOT substitute for a Tier A/B comparative result** —
  it carries the identical oracle ceiling.

## Screen-tier oracle matching has a real ceiling (2026-07-12 first dogfood run)

`known-defects.json` entries are drawn from real, organic multi-file/multi-hunk
commits; oracle-mode `scoreDefectLocalization` can only credit a match against
the ONE specific curated defect per entry, but a careful model review of a real
commit often finds OTHER genuine, describable issues in the same diff instead
(confirmed directly — both GLM and GPT-5.6 found real, valid bugs in
KD-005/015/017's diffs, just not the specific curated one). Both models scoring
`recall:0` on the same 4-case run reflects this structural gap, not
equal-and-bad model quality. A trustworthy comparative verdict needs either
more surgical single-issue KD entries or a scoring redesign that credits "a
real finding in the right file/region" — not yet built. Don't over-read a low
screen-tier recall without checking the raw per-case extraction output first.
**This applies to `promotion` tier's Tier C fallback too** (`scoreArmTierC`
uses the SAME single-shot `extractStructured` mechanism as `screen` tier, not
the full 5-pass `runAuditGenerationArm` path) — a Tier C promotion "verdict"
carries the identical ceiling and is not a real comparative signal either.

## Egress false-positive classes found + fixed (2026-07-12)

**Class 1 — judge-payload prose tripping the path gate.** `promotion` tier's
Tier A/B path is real generation; blind-judging (Gemini) used to trip the
sensitive-path egress gate on genuine findings. A finding's own prose ("a
token/size cap... not enforced globally") read as a word/word-shaped path
mention to `findSensitivePathMentions`
(`scripts/lib/model-eval/egress-path-scan.mjs`) purely because English uses
`/` for "or", not a directory separator, and the first word ("token")
happened to match `sensitive-paths.mjs`'s bare `tokens?`/`password` keyword
patterns (correct and intentionally broad for REAL path classification, wrong
applied to prose). Fix: a `looksLikeRealPath` gate now requires actual path
evidence — dotfile prefix, anchor (`./`, `~/`, `/`), a real filename
extension, 3+ path segments, or an explicit `.aws`/`.ssh` mention — before
trusting a bare-keyword match; unambiguous branches (`.env*`, `id_rsa*`)
always pass. Regression-guarded by `tests/egress-path-scan.test.mjs`;
validated against all 19 known-defect descriptions + 1082 real
grading-rationale text fields from the tiered-recall corpus with zero false
positives. Tier A/B generation itself was already confirmed working
end-to-end (both GLM and GPT-5.6-Terra produced 13-14 real HIGH findings on
the same known-defect commit) — the judge-payload gate was the last blocker
for a real GLM-vs-GPT-5.6 comparative verdict.

**Class 2 — a much bigger false-positive class hiding behind the first, fixed
same day.** `findSensitivePathMentions` also runs on the RAW DIFF in
`known-defect-corpus.mjs::loadCorpusCase` (not just judge prose), and its
`.env`-branch match started mid-identifier: `process.env.GEMINI_API_KEY` or
`import.meta.env.X` (ordinary JS/TS property access, present in nearly every
commit that reads config) produced a token indistinguishable from a real
`.env.production`-style file mention. Fixed with a `(?<!\w)` negative
lookbehind before the leading dot — a genuine `.env` FILE mention is always
preceded by whitespace/quote/path-separator/start-of-string, never a bare
identifier character, so the lookbehind costs no real recall. Confirmed by
mechanically re-running the deterministic corpus gates (diff-size, egress,
path-mention — no LLM calls) over all 331 already-harvested-but-uncurated
`claude-engineering-skills` rows in
the retired candidates snapshot (last at git `2a4e6135`; the miner now regenerates candidates): clean
(gate-passing) candidates went 88 → 146 after this fix alone. **The 6/8
corpus gap was never a candidate-supply problem — it was almost entirely this
gate.**

**Three residual gaps closed the same day**: (a) the mention scan now flags
only the `sensitive` category — `generatedNoise` (lockfiles, `*.min.js`,
`*.map`) is a body-egress category and a mere lockfile path MENTION carries
no secret, so diffs touching `package-lock.json` alongside real code no
longer block (body-egress call sites keep the conflated `isPathSensitive`,
correct there); (b) tokens containing regex-source metachars
(`(){}[]|*+?^$\`) are rejected — real paths never contain them, so the
security tooling's own pattern literals (`/(^|\/)id_rsa.*$/i`) no longer
self-trip (plain-string fixtures like `'.ssh/id_rsa'` still trip, correctly —
indistinguishable from a real mention); (c) the shared classifier's `tokens?`
pattern carves out code/style extensions (`tokens.mjs`/`.ts`/`.css`/… are
design-token modules, not credentials) while `tokens/` dirs, bare
`token(s)`, and data files (`tokens.json`, `tokens.yaml`) stay sensitive — a
code file embedding a real token literal is still caught by the content
scanner. One strengthening attempt was tried and REVERTED same-day
(trailing-punctuation stripping made prose like "keys in .env)" flag,
silently re-blocking two valid corpus entries) — **historical recall is the
contract; don't re-add it**. All guarded in `tests/egress-path-scan.test.mjs`
+ `tests/sensitive-paths.test.mjs`.

## First real promotion-tier run (2026-07-13): GLM-5.2 vs GPT-5.6 → `keep`

Genuine Tier A (blind, cross-family judged, all three lineages independent),
8 cases across 3 of the operator's own repos, cost $1.87 total. GLM's
false-positive rate (80.9%) exceeded 1.15× GPT-5.6's (67.6%) — the metric
that actually drove the verdict, and a trustworthy one (computed from the
judge's per-finding call, not curated-defect matching). **The recall column
(12.5%/0%) is NOT a trustworthy quality signal** — a raw spot-check of the
one case whose output survived confirmed both models produced ~49 real,
substantive findings each but neither matched the ONE curated defect closely
enough for the exact-match scorer to credit it (the oracle-mode ceiling
above, now reproduced at promotion tier on an independent case, not just
screen tier). Corpus pruned 25→18 entries as a prerequisite (7
permanently-unloadable: egress-blocked, oversized, or unresolvable git
history — verified mechanically, not curated away). Full write-up incl. the
raw-finding evidence and a governance note on the cross-repo egress
authorization boundary that held even under direct repeated user request:
[`docs/research/experiment-3-model-swap-glm-vs-gpt.md`](../research/experiment-3-model-swap-glm-vs-gpt.md).

## Adjudicator role — FIRST RUN 2026-09-07 (was: never run since 2026-07-14)

**It could not have run.** `model-eval-adjudicator.mjs` passed
`resolveRepoIdentity().repoUuid` into `getAdjudicatorGroundTruth`, whose SQL
filters `audit_runs.repo_id` — an FK to `audit_repos.id`. Both ids are
uuid-shaped, so the wrong one matched nothing and the CLI reported
`insufficient_ground_truth: only 0 labeled rows` against 3,413 real ones. Fixed
by a guard at the read seam (`assertRepoRowId`), not at the call sites, because
three call sites had it and a fourth would have reacquired it.

Two further defects surfaced on that first run, both since fixed: the sample was
`rows.slice(0, n)` over a `decided_at DESC` read, which drew 10 rows that were
all `true_positive` and left `falsePositiveRate` **null** while still emitting a
verdict; and `tests/model-eval-adjudicator-cli.test.mjs` had been relying on the
corpus being too small to run, so repairing the bug turned it into a test that
billed a provider on every `npm test` (now air-gapped).

The paragraphs below are retained as the historical record of what was
outstanding.

Unlike the auditor role above, **no `model-eval-adjudicator.mjs` run had ever
been executed** — screen or promotion tier, any candidate. The harness
supports it identically (`node scripts/model-eval-adjudicator.mjs --candidate
<spec> --tier screen|promotion`), and the shared core (route resolution,
structured extraction, verdict computation) is the same machinery the
auditor-role run above already exercised — nobody has pointed it at a real
candidate yet.

**What running it needs**:
- **Tier C** (always available, cheapest first signal) — `structured-
  extractor.mjs` scores the candidate as a T/F extractor against
  `getAdjudicatorGroundTruth()` (real, labeled `audit_findings` rows via
  `scripts/lib/store/model-ab.mjs`). No live shadow run required.
- **Tier A/B** (comparative — only reachable when `route-catalog.mjs` judges
  candidate/baseline as genuinely independent lineages) — points
  `gemini-review.mjs`'s `FINAL_REVIEW_SHADOW` mechanism at the candidate for
  `minLiveShadowRuns` live runs (default 20, mirroring the shadow-final-
  review A/B's own pre-registered stopping rule), then finalizes via
  `finalize-shadow-eval.mjs`.
- Thresholds are the same uncalibrated v0.1 bootstrap values as the auditor
  role (`config/adjudicator-thresholds.json`) — not yet empirically
  validated by a real run either.

**Cross-reference for the tiered-recall pipeline**: Stage 2 of that pipeline
(`docs/plans/tiered-recall-audit-pipeline.md`) uses Gemini as its adjudicator.
That plan's Phase 14 production-flip review is a natural moment to also ask
whether Gemini is still the right adjudicator choice — the two decisions are
independent (Phase 14 doesn't require this eval to run first) but they touch
the same "which model does final review" question, so decide them together
rather than flipping Phase 14 and separately forgetting this is still open.

## Moved from AGENTS.md (2026-11-02)

> **Verbatim snapshot** of what AGENTS.md said here before the 2026-11-02 trim
> (docs/plans/skill-best-practice-alignment.md, Track C), kept so no rule is lost.
> Where it disagrees with the sections above, **the sections above are current**.

AGENTS.md's "Model Swap-In Evaluation Harness" section was condensed to a stub to
cut the per-session context cost (plan: `docs/plans/skill-best-practice-alignment.md`
Track C); the "synchronous swap" and "evidence under the contract" bullets stay
resident there. Its full former text, verbatim (link targets re-based to this file):

A standing suite (`scripts/lib/model-eval/`) answering "is this new LLM release
worth switching to?" for the **auditor** (currently GPT) or **adjudicator**
(currently Gemini) role. Entry:
`node scripts/model-eval-{auditor,adjudicator}.mjs --candidate <spec> --tier screen|promotion`
— **step-by-step playbook in the runbook below; start there.**

**Load-bearing invariants** (mechanics, tiers, history in the docs below):
- **Accepted false-negative direction**: a Tier-C-only run (restricted-catalog
  Azure) can never emit `verdict:'switch'` — only `keep`/`inconclusive`/
  `manual_review_required`. Schema-enforced, not a convention.
- **The oracle-matching recall ceiling**: scoring credits only the ONE curated
  defect per entry while real models find OTHER genuine bugs in the same diff, so
  **low recall is not a quality signal** — read the raw per-case output first and
  treat recall as a floor; FP-rate + cost decide. Tier C never substitutes for a
  Tier A/B comparative result.
- **Egress-gate prose/diff false positives: fixed 2026-07-12** — historical recall
  is the contract; don't re-add trailing-punctuation stripping (tried, reverted:
  it re-blocked valid entries).
- **Verdicts**: GPT auditor `gpt-6.1-terra` (10-28, half the cost, quality matched on 11 cases,
  [exp-8](../research/experiment-8-gpt-terra-auditor-swap.md)); GLM-5.2 → keep GPT (07-13).
- **A model swap is SYNCHRONOUS, never a background window**: run it when the model
  ships, adjudicate in the same sitting, verdict → `docs/research/`. Passive
  collection killed arm-eval and produced five false "window met" reads. Only
  intervention-over-organic-work earns a shadow; exactly two are open
  (tiered-pipeline, final-review 2nd gate). **Do not add a sixth collector.**
- **Evidence counts only if produced under the contract the stopping rule
  validates**: stamp `contractEpoch` **at the collector** and verify by match.
  Unstamped ⇒ ineligible, never "assume current"; bump on a meaning-changing fix
  and re-collect — **never backfill by date**, the relabelling that let the fifth
  false green through.

→ **Operational reference**: [`docs/runbooks/model-eval-harness.md`](model-eval-harness.md) · **Design + prior-art trace**: [`docs/plans/model-swap-eval-harness.md`](../plans/model-swap-eval-harness.md) · **First real verdict write-up**: [`docs/research/experiment-3-model-swap-glm-vs-gpt.md`](../research/experiment-3-model-swap-glm-vs-gpt.md).
