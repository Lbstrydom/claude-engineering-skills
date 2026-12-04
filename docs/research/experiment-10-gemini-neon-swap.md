# Experiment 10 — Gemini 4 Neon (`gemini-4-neon`) as final reviewer and as auditor

<!-- population: not-store-derived — every figure is from provider usage returned to the final-review CLI or a scratch probe on a pinned fixture; the store was read only to pick transcripts and was detached (AUDIT_DB_URL empty) for every paid call -->

**Date**: 2026-12-04 · **Roles**: final reviewer (Arm A, primary) and auditor (Arm B, Tier C only) · **Question**:
should Gemini 4 Neon, released 2026-11-18 at $3 / $0.15 cached / $15 per 1M tokens, replace `gemini-4-argon` as the
final reviewer, or sit beside or replace the `gpt-6.1-terra` auditor pin set by
[experiment 8](./experiment-8-gpt-terra-auditor-swap.md)?

**Verdict, final reviewer: recommend switching to `gemini-4-neon` before 2026-12-15.** Over 10 real CES `/audit-code`
transcripts, replayed through the production final-review CLI, Neon raised 3 findings. A hand check against the code
found all 3 real, and none had been raised in that audit's rounds. Argon, at the production effort, raised 1 finding,
which is latent and partly repeats a round finding. Argon at `high` effort, rerun on the 3 transcripts where the
defects are, raised none. Neon cost the same as Argon per review ($0.374 vs $0.380, `measured`) and took a median 57 s
against 12 s, well inside the 270 s gate timeout (its slowest review took 86 s).

"Keep" is no longer an option: Google has deprecated Argon, and from 2026-12-15 every Argon request is served by
`gemini-4-carbon`. Carbon matched Neon's findings (3 real, the same 3) at 1.4x Neon's cost. It took a median 118 s, and
2 of its 10 first attempts hit the production 270 s timeout. In production that fails the gate. A switch is Louis's
call, so nothing default changed here: `FINAL_REVIEW_MODEL` in `~/.audit-loop.env` still reads `gemini-4-argon`.

**Verdict, auditor: keep `gpt-6.1-terra`.** On experiment 7's 11 cases Neon named a file in the expected set as often
as Terra (3 of 11 each, same 3 cases), named the same file as Terra in 9 of 11, and found no expected file Terra
missed. It cost 15.6x as much ($2.916 vs $0.187 for 11 cases) and took a median 111 s against 15 s. It would also
put a Gemini model on both sides of the gate (§5).

n is small (10 transcripts, 11 cases), there was one rater, and the 3 real findings are the whole effect. Read the
final-reviewer verdict as "Neon is at least as good as Carbon for less, and the incumbent is going away", not as a
measured recall difference.

---

## 1. What was measured

Revision `5a293d09` (pinned fixture `exp10-neon-2026-12-04`, created with `npm run fixture:create` and removed after
the run). Exception: the Neon and Argon reviews of transcript T1 ran on the smoke fixture at `3018ecfe`. That
fixture differs only by the parser in §3.2, which the final-review path never calls. All figures are `measured` unless
labelled otherwise.

### 1.1 Access and rates

Read from Google's model and pricing pages on 2026-12-04, Standard tier (per 1M tokens):

| model | input | cached | output | note |
|---|---|---|---|---|
| `gemini-4-neon` | $3.00 | $0.15 | $15.00 | stable id, no `-preview`; thinking levels low/medium/high/xhigh |
| `gemini-4-argon` | $4.00 | $0.20 | $20.00 | **deprecated**; routes to Carbon from 2026-12-15. The introductory $2/$10 ended 2026-11-30 |
| `gemini-4-carbon` | $4.00 | $0.20 | $20.00 | Argon's successor |

None of the three has a prompt-length tier. On a raw `generateContent` call, each answered with `modelVersion` equal
to the id requested, and each accepted the transport's `thinkingConfig.thinkingBudget`.

### 1.2 Arm A: final reviewer

**Input.** 10 CES `/audit-code` transcripts from 2026-11-28 to 2026-12-03. Each is the latest transcript of its
session whose plan file exists at the pinned revision, and each was reviewed by Argon in production. Transcripts were
taken from `.audit/transcripts/`, with plans matched through `audit_runs.audit_session_id`. Argon's original verdict
on these transcripts was CONCERNS for 2 of them (T1, T2). A transcript does not carry its code, so the reviewer read code from the
pinned tree, the same tree for every arm. As in experiment 4, absolute findings can reflect code that moved after
the audit. The comparison between arms holds.

**Method.** Each arm ran the production CLI unchanged:
`gemini-review.mjs review <plan> <transcript> --mode code --provider gemini`, with
`FINAL_REVIEW_MODEL=<arm>`, `AUDIT_DB_URL=` (empty, so no store writes), `LEARNING_DISABLE=1`, no shadow, at the
production effort (`FINAL_REVIEW_REASONING_EFFORT=medium`, which the transport sends as `thinkingBudget: 8192`). Runs
were sequential, all 30 within one sitting. Every review's `_model` names the arm. All 33 completed outputs (Arm A, the
retries and the `high` reruns) carried every required schema field.

| arm | reviews | cost | per review | input tok | output tok (thinking) | median latency (range) |
|---|---|---|---|---|---|---|
| `gemini-4-neon` | 10 | **$3.740** | $0.374 | 926,577 | 64,025 (57,565) | **57 s** (30–86) |
| `gemini-4-argon` | 10 | $3.802 | $0.380 | 926,346 | 4,848 (**0**) | 12 s (10–19) |
| `gemini-4-carbon` | 10 + 2 timeouts | $5.374 | $0.537 | 926,757 | 83,367 (77,713) | 118 s (45–176) |
| `gemini-4-argon`, `high` | 3 (T1, T4, T5) | $1.630 | $0.543 | 331,237 | 15,228 (14,048) | 49 s (42–75) |

Costs come from each review's `_usage` tokens at the §1.1 rates. `output_tokens` already includes thinking, so it is
billed once (see §4 for why `_usage.costUsd` is not used). Carbon timed out at 270 s on its first attempt at T1 and
T10. A retry of each completed in 149 s and 126 s, and the table uses the retries. The timed-out calls reported no
usage.

**Findings, hand-adjudicated.** Opus checked each finding against the code at the pinned revision and against the
transcript's own rounds, which shows whether the audit had already raised it. Opus is independent of the Gemini arms.

| transcript | Neon | Argon (medium) | Argon (`high`) | Carbon |
|---|---|---|---|---|
| T1 own-model PR work items | **real, MED** (blocks the gate) | latent, partly repeats a round finding (MED) | none | **real, MED**, the same defect (on retry) |
| T4 own-model full capture | **real, LOW** | none | none | **real, LOW**, the same defect |
| T5 fleet lease CI marker | **real, LOW** | none | none | **real, LOW**, the same defect |
| T2, T3, T6–T10 | none | none | not run | none |

The three real defects:

1. **T1, `scripts/lib/capture/sweep-first.mjs:35`**: `sweepPrs` keeps `status:'ok'` and records a cap only in
   `partial` / `linkage.partial` (`scripts/lib/ledger/pr-sweep.mjs:399,411`). `sweepBeforeReport` reads only
   `j.status`, so a capped sweep reports `pr-sweep: ok` and the report can exit 0. The module's own docstring says
   "A sweep that is unavailable or partial is STATED, never omitted". None of rounds 1–5 raised it.
2. **T4, `scripts/lib/audit/run-telemetry.mjs:142`**: `usageCostUsd(entry.usage) ?? cost.totalUsd` reprices a pass
   whose usage carries `cost_usd: null` (one unpriced unit) at the aggregate tier. `finding-assembly.mjs:917` was
   fixed to keep that null (`runCostUsd`), so the two cost readers disagree. Round 1 raised a different
   `usageCostUsd` issue.
3. **T5, `scripts/lib/fleet/lease-cmd.mjs:191-193`**: the D6 `--ci` refusal runs before `LEASE_RUN_TOKEN_ENV` is
   read. A nested `lease run` inherits `FLEET_CI_MARKER`, so inside a marked CI job a nested non-`--ci` run exits 2
   instead of re-entering. `LEASE_ONLY_FLAGS` says `--ci` does not apply to nested runs. No round raised it.

Argon's one finding (T1, `completeness.mjs:248` uses `startsWith('skipped:')` where the renderer uses
`SWEEP_NON_GATING`) describes a real divergence. Nothing emits a `skipped:` status outside the list, so it is latent,
and its crashed-child half repeats round 5's MEDIUM.

**Precision** (`derived`): Neon 3 of 3 real. Carbon 3 of 3 real (counting the T1 retry). Argon 0 of 1 real, 1 latent.
No arm reported a `wrongly_dismissed` item. Every verdict was APPROVE except T1: Neon (CONCERNS, blocked), Argon at
medium (CONCERNS, approve with debt) and Carbon (CONCERNS, blocked, on retry). Argon's original production CONCERNS on T2
did not reproduce in any arm.

### 1.3 Production Argon does not think at the production effort

Argon reported 0 thinking tokens on all 10 Arm A reviews. A raw budget sweep on one prompt, run once per budget and
twice at 8192 and 16384:

| `thinkingBudget` | 4096 | 8192 | 8192 | 12000 | 16000 | 16384 | 16384 | 24576 |
|---|---|---|---|---|---|---|---|---|
| Argon thoughts | 0 | 0 | 0 | 819 | 523 | 326 | 767 | 833 |
| Carbon thoughts | 122 | 170 | 195 | 1,689 | 1,176 | 1,230 | 1,266 | 1,327 |

At budgets up to 8192 Argon does not think; at 12000 and above it does. `FINAL_REVIEW_REASONING_EFFORT=medium` maps
to 8192 (`GEMINI_THINKING_BUDGET_BY_EFFORT`), so the production final gate has been running Argon without reasoning.
The `high` rerun in §1.2 rules this out as the reason Argon missed the three defects: thinking 3.5K–6.9K tokens per
review, it still raised nothing on T1, T4 or T5. Neon thinks at 8192 (674 thoughts on the same probe).

### 1.4 Arm B: auditor, Tier C raw-output probe

Experiment 9's scratch probe no longer existed, so it was rebuilt on the same seams (`loadCorpusCase` +
`extractStructured`, `resolveCandidateRoute` with `{kind:'pinned-model'}`). It covers the same 11 cases (KD-021, KD-005,
KD-006, KD-024, KD-016, KD-018, KD-013, KD-026, KD-012, KD-020, KD-019) across three repositories, corpus
`known-defects.json` at the pinned revision. Both arms ran at default effort (no dials), in the same sitting. The
probe refuses to run unless `route.resolvedModel` equals the requested id, which is experiment 9's $0.77 lesson.
Every record names its resolved model.

| arm | cases | file in expected set | input tok | output tok | cost (11) | median latency |
|---|---|---|---|---|---|---|
| `gpt-6.1-terra`, default | 11 | 3 | 166,133 | 4,086 | **$0.187** | 14.6 s |
| `gemini-4-neon`, default (`high`) | 11 | 3 | 191,182 | 156,148 (154,022 thinking) | **$2.916** | 110.9 s |

"File in expected set" is an exact match on `hiddenGroundTruth.files`, as in experiment 9. Terra scored 6 of 11 on
that measure in experiment 9 and 3 of 11 here, so this measure moves by 3 between sittings for the same model, and
n=11 cannot rank two models.

Hand comparison: Neon named the same file as Terra in 9 of 11 cases and described the same defect in 7 (KD-006,
KD-016, KD-018, KD-013, KD-026, KD-012, KD-020). The two arms hit the same three cases (KD-024, KD-026, KD-020).
Neither matched a case's rubric defect where it missed the file. Neon spent 99% of its output on reasoning (`derived`).

The screen tier was not run. The route now exists (§3.2). It was skipped for two reasons: at Neon's measured ~$0.27
per case, 4 cases would have taken the total past the coordinator's $20 stop line, and the Tier C result (15.6x the
cost for the same hits) already decides the auditor question.

## 2. Cost

At list rates Neon is 25% cheaper per token than Argon or Carbon. It thinks, though, so per review it lands level
with a non-thinking Argon and about 30% under Carbon (`derived` from §1.2). For the final gate, the real choice from
2026-12-15 is Carbon (on the deprecation route) or Neon. Neon costs $0.374 per review and Carbon $0.537 (`measured`,
mean of 10).

As an auditor, Neon is 15.6x Terra per case (`derived` from §1.4), driven by reasoning output at $15 per 1M.

## 3. Changes in this PR

### 3.1 Pricing

`scripts/lib/model-pricing-table.mjs`:

- adds `gemini-4-neon` ($3 / $0.15 / $15) and `gemini-4-carbon` ($4 / $0.20 / $20);
- raises `gemini-4-argon` from the expired $2/$10 to $4 / $0.20 / $20.

Every Argon final review since 2026-12-01 had been metered at half its rate. `tests/model-pricing-pool-coverage.test.mjs`
covers all three rows; it went red, then green. `PRICING_VERSION` is not bumped, following experiment 9: it is part
of the bake-off `lockDigest`, and no campaign uses these rows.

### 3.2 Route

The model-eval harness refused `gemini-4-neon` as "not a recognizable first-party model id": Gemini 4 names models
after elements, not `pro`/`flash`. A new `parseGeminiNamedModel` in `scripts/lib/gemini-named-models.mjs` (a separate
module because `model-resolver.mjs` is at its size-ratchet ceiling), with an explicit element list (`argon`,
`carbon`, `hydrogen`, `neon`), feeds `parsePinnedModel` only. `parseGeminiModel` is unchanged on
purpose: its tier keys pricing (`pricingKey` → `gemini-<tier>`, which would move Neon onto a `gemini-neon` row) and
sentinel buckets. All Gemini 4 element names share one lineage, `google:gemini-4`, not one per element: Google
redirects names between models (Argon to Carbon), and per-element lineages would let two names for one model count as
independent (the PR's audit round 1). An uncatalogued named id still fails closed to Tier C. Tests in
`tests/adjudicator-sample-and-pinned-model.test.mjs` went red, then green.

## 4. Found in passing, not fixed here

- **`finalReviewCostUsd` bills thinking twice.** `scripts/lib/telemetry/final-review-call.mjs:35` adds
  `thinking_tokens` to `output_tokens`, but `normalizeGeminiUsage` already folds thoughts into `output_tokens`. Every
  final review by a thinking model over-reports its `_usage.costUsd` and its telemetry `cost_usd`: the Neon smoke read
  $0.599 against a true $0.456. `tests/final-review-cost-usd.test.mjs` (#450) asserts the doubled figure. This
  experiment priced from raw tokens instead.
- **Argon at `medium` does not think** (§1.3). This matters only if Argon or the `medium` mapping stays.
- **The three defects in §1.2** are real code bugs in CES, independent of any model choice.
- **Independence is keyed per tier, not per vendor.** The harness's `modelLineage` is `google:pro`, `google:flash`,
  and now `google:gemini-4`. It would therefore treat a Gemini 4 auditor and a Gemini Pro final gate as different
  families once both are catalog-verified. This predates this PR. See §5.

## 5. Independence

The auditor (GPT) and the final gate (Gemini) are independent by vendor today. A Gemini auditor would review the
same diff that a Gemini final gate then judges: same vendor, same training lineage, correlated blind spots. With
Neon in both roles it would be literally the same model. The final gate exists to be independent of the generator,
so the auditor verdict would be "keep" even if Neon matched Terra's cost. The harness would not flag this pairing
(§4, last item).

## 6. Spend

**$17.76 `measured`**, plus up to about $1.1 `expected` for the two Carbon calls that timed out (they returned no
usage; bounded by the cost of their retries):

| item | cost |
|---|---|
| Arm A: Neon 10, Argon 10, Carbon 10 (incl. 2 retries) | $12.92 |
| Arm A: Argon `high` on 3 | $1.63 |
| Arm B: Terra 11, Neon 11, plus the one-case Neon smoke | $3.22 |
| raw `generateContent` probes (about 20 calls) | under $0.05 (`expected`) |

The budget gate came after the smokes: projected $14.3 total, ×8 = $114, over $25. It was referred to the CES
coordinator, and Louis approved the full run with a $20 stop line.

## 7. Revisit trigger

Rerun Arm A, on fresh transcripts with the same CLI and the same hand adjudication, if any of these happens:

- Google changes Neon's or Carbon's price or default thinking behaviour, or ships a new Gemini 4 element;
- Neon, once in production, times out at 270 s or its median review time doubles;
- the final reviewer's role changes (a new prompt contract, or `--batch` becomes the default);
- a discriminating auditor evaluation exists (experiment 7 §5). That, not this n=11 probe, is what could reopen the
  auditor question, and only together with an answer to §5.

To switch (Louis's call): set `FINAL_REVIEW_MODEL=gemini-4-neon` in `~/.audit-loop.env` before 2026-12-15. Neon
thinks at the current `medium` mapping, so the effort setting can stay.
