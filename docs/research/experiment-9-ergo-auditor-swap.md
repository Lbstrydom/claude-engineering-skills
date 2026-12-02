# Experiment 9 — Amazon Ergo (`amazon/ergo-1.0`) as the auditor

<!-- population: not-store-derived — every figure is from provider usage returned to a scratch probe or the screen run's own output on a pinned fixture, not a store query -->

**Date**: 2026-12-02 · **Role**: auditor (the 5-pass generator) · **Question**:
should Amazon Ergo, released 2026-12-01 as open weights and served on
OpenRouter at $1 / $3 per 1M tokens, replace or sit beside the
`gpt-6.1-terra` auditor pin set by
[experiment 8](./experiment-8-gpt-terra-auditor-swap.md)?

**Verdict: do not switch.** On experiment 7's 11 cases, Ergo cost **4.4x to 5.6x**
Terra's default-effort cost on identical input (`derived` from measured usage),
because it spends 44x to 60x Terra's output tokens on reasoning. Its median
latency per case was 196 s at `medium` and 367 s at `high`, against Terra's 14 s.
Quality was not better: it named a file in the expected set in 3 of 11 cases at
both efforts (Terra default: 6 of 11), and one claim checked by hand cites an
identifier that has never existed in the repository. The route is kept, reviewed
and priced, so a later discriminating run can use it without new code.

Ergo is also **not distillable** under OpenRouter's flag, so its outputs are not
training data for the own-model work; the export does not yet enforce that (§3). That is recorded in
[own-model-full-capture.md §7.1](../plans/own-model-full-capture.md); D3 is
unchanged.

---

## 1. What was measured

Revision `842c4cc8` (pinned fixture `ergo-eval-2026-12-02`, created with
`npm run fixture:create` and removed after the run). Corpus `known-defects.json`
v4. Store `d5a9d07b91225a93`. All figures `measured` unless labelled.

### 1.1 Access and route facts

Read from OpenRouter's model and endpoint catalogs on 2026-12-02:

- Id `amazon/ergo-1.0` (canonical `amazon/ergo-1.0-20261201`). Context 1,048,576
  tokens, max completion 131,072. Reasoning is mandatory.
- List price $1 / $3 per 1M, cached read $0.03. Endpoints: InferenceNet (mxfp4)
  $0.90 / $2.70 without `structured_outputs`; Reka, io.net, Featherless, Morph and
  Amazon Bedrock global at $1 / $3; Bedrock US at $1.10 / $3.30.
- The Bedrock id is `amazon.ergo-1.0`, reached only through the inference
  profiles `us.` and `global.` (`derived`: read from the Bedrock model card, not
  called). No Bedrock transport was wired: this repo has no AWS account to use.

A one-call smoke through the existing `ossStructuredCall` seam, with
`provider:{require_parameters:true, sort:'price'}` and `reasoning:{effort}`,
returned schema-conformant output. Billed cost matched $1 / $3, so
`require_parameters` dropped the cheaper InferenceNet endpoint, which lacks
structured output. Effort `none`, `low` and `high` each returned (n=1 each;
reasoning tokens 900, 374, 185, so whether effort is honoured is unmeasured).

### 1.2 Routing added

- `amazon` joins `MODEL_VENDORS`, with aliases `amazon`, `ergo` and `nova`, so the
  OpenRouter id, the Bedrock dotted id and a bare `ergo-1.0` all resolve to one
  family. `tests/model-family-route-independence.test.mjs` covers the three
  spellings (red, then green).
- `amazon/ergo-1.0` is appended to `OSS_POOL.reasoner` (not the head), making it a
  reviewed route: lineage `known`, judge tier A, independence-eligible.
- `OSS_PRICING` carries the verbatim id at $1 / $3. `PRICING_VERSION` is not
  bumped: it is part of the bake-off `lockDigest`, and a bump would invalidate
  campaign locks for a row no campaign uses.

Select it with `OSS_REASONER_MODEL=amazon/ergo-1.0` and the candidate
`{"kind":"oss-role","role":"reasoner"}`.

### 1.3 Harness screen tier (run of record)

```bash
OSS_REASONER_MODEL=amazon/ergo-1.0 node scripts/model-eval-auditor.mjs --candidate '{"kind":"oss-role","role":"reasoner"}' --tier screen --reasoning-effort high --repo-roots C:/GIT/claude-engineering-skills,C:/GIT/ai-organiser,C:/GIT/wine-cellar-app
```

runId `6d30810d-9e5c-46c6-8e12-05c1c0f17da3`, verdict `inconclusive`,
nextAction `reject` ("did not meet oracle floors"), recall 0. Selection stamp:
corpus v4, digest `feaf9616…fa1d3`, seed 2025119617, cases KD-002, KD-018,
KD-008, KD-019. Cost $0.501 for 4 cases, about 7x Terra's roughly $0.07 for the
4 cases of experiment 8's screen run.

The auditor CLI has no `contractEpoch`; that stamp exists only in
`model-eval/decision/*`. Its equivalent is the selection stamp above
(`corpusVersion`, `corpusDigest`, `corpusLoaderVersion`, `selection`), which
the run carries. No shadow collector was added.

Unlike the GPT-vs-GPT swaps, Ergo is in a different independence group from the
GPT generator, so the route evidence makes the promotion tier (5-pass
generation plus a blind judge) possible. It was not run; see §6.

### 1.4 Tier C raw-output probe

A scratch probe ran the harness's own `loadCorpusCase` + `extractStructured`
over experiment 7's 11 cases (KD-021, KD-005, KD-006, KD-024, KD-016, KD-018,
KD-013, KD-026, KD-012, KD-020, KD-019) across three repositories, keeping every
output and its usage. Terra arms were rerun in the same sitting as the baseline.

| arm | cases | file in expected set | output tok | reasoning tok | cost (11) | median latency |
|---|---|---|---|---|---|---|
| `gpt-6.1-terra`, default effort | 11 | 6 | 4,910 | 4,037 | **$0.191** | 14.2 s |
| `gpt-6.1-terra`, `high` | 11 | 3 | 16,919 | 15,894 | $0.251 | 43.3 s |
| `amazon/ergo-1.0`, `medium` | 11 | 3 | 293,820 | 292,177 | **$1.070** | 196.4 s |
| `amazon/ergo-1.0`, `high` | 11 | 3 | 214,562 | 212,767 | $0.832 | 366.5 s |

Input was 166,133 tokens per Terra arm and 188,120 per Ergo arm (different
tokenisers, same prompts). Ergo cost is the probe's `costFromUsage` at the
$1 / $3 row; all 22 Ergo calls reported `reasoningEffort` as forwarded and
none errored. "File in expected set" here is an exact match on the case's
`hiddenGroundTruth.files`, so the Terra counts differ from experiment 8's
looser count; they are comparable within this table.

Per-case Ergo latency ranged from 5 s to 1,770 s; six of 22 calls took over
ten minutes. Three `high` calls returned under 200 output tokens after 182 s to
1,770 s.

**Instrument check.** The first Ergo probe run resolved `z-ai/glm-5.2`, not
Ergo: `pickOssModel` reads `process.env`, and the probe had passed the model in
a separate `env` object. That run ($0.77) is discarded. The rerun sets the
environment before resolving the route, asserts `resolvedModel ===
'amazon/ergo-1.0'`, and records it in the output. The screen run was not
affected: its environment was set in the shell, and its cost row names
`amazon/ergo-1.0`.

### 1.5 Hand comparison of the findings

Against Terra at default effort, Ergo (either effort) named the same file in 8
of 11 cases, and described the same defect in 6 (KD-021, KD-024, KD-018 at
`high`, KD-013 at `high`, KD-012, KD-019 at `medium`). Terra found three
expected files Ergo missed (KD-005 `arm-eval/judge.mjs`, KD-006
`store/plans-ship.mjs`, KD-016 `openai-audit.mjs`). Ergo found no expected file
Terra missed.

| case | Ergo claim | check |
|---|---|---|
| KD-026, `high` | the generated trigger function uses `targetTableName`, never declared in the loop scope | **false**: `git log --all -S targetTableName` returns nothing; the identifier has never existed in this repository |
| KD-020, both | the new dependency install ignores `--dry-run` | not checked; plausible, a different claim from Terra's |
| KD-006, both | `recordSymbolEmbedding` passes a JS array to a pgvector column | not checked; Terra at `high` makes the same claim |

n=11, one rater, one hand check. This supports "not better and much slower",
nothing stronger.

## 2. Cost

Rates read 2026-12-02 from OpenRouter's catalog ($/1M): `amazon/ergo-1.0`
$1 input / $0.03 cached / $3 output. Terra's rates are unchanged from
experiment 8 ($1 / $0.05 / $5).

Ergo's output rate is lower than Terra's, but it spends 44x to 60x the output
tokens, so its per-case cost is 4.4x to 5.6x Terra's default and 3.3x to 4.3x
Terra's `high` (`derived` from §1.4).

## 3. Training-data reading

Recorded in full in
[own-model-full-capture.md §7.1](../plans/own-model-full-capture.md). In short:
the weights licence permits fine-tuning and commercial use; OpenRouter's
`enforce_distillable_text:true` returns 404 for Ergo while DeepSeek and Qwen
controls route under the same flag; AWS Service Terms §50.5 restricts using
output for training an AI model. So Ergo outputs are not train-eligible under
today's terms, but the export does not yet enforce that: §2.8 keys training
eligibility on the OpenRouter backend, not the model, so an Ergo record routed
through an accepted backend would be admitted. A model-level exclusion for
`amazon/ergo-1.0` is a pending G-TERMS decision for the operator; until then no
organic route selects Ergo. D3 is unchanged.

## 4. Spend

About **$3.62** (`measured` usage at list rates): Ergo probe $1.90, Terra
baseline probe $0.44, discarded GLM run $0.77, screen run $0.50, smokes and
distillation probes about $0.01. Estimated before spending at about $3 for the
Ergo arms; ×8 is $24, under the $25 bar.

## 5. Revisit trigger

Run the promotion tier (§6) or rerun this probe if any of these happens:

- OpenRouter lists a cheaper Ergo endpoint with `structured_outputs`, or Ergo's
  reasoning output per case falls by an order of magnitude (a new revision or a
  working effort dial);
- a discriminating auditor evaluation exists (experiment 7 §5), since n=11 Tier
  C cannot rank two models;
- OpenRouter marks Ergo distillable, or AWS publishes terms permitting training
  on its outputs (this changes §3, not the auditor verdict).

## 6. Not run: promotion tier

Ergo is the first OSS reasoner route evaluated here that is independence-eligible
against the GPT generator, so a promotion-tier run would get a blind judge rather
than falling back to Tier C. At about $0.12 per screen case and five passes per
case, a meaningful promotion run is estimated at over $25 after the ×8 rule, and
needs the operator's approval. It is offered, not recommended: the cost and
latency figures above already rule Ergo out as a replacement whatever the judge
says.
