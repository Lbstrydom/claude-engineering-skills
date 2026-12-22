# Experiment 12: Mistral 5 Flash, step 1

<!-- population: not-store-derived — every figure comes from the pinned run's own files (findings, call ledger, blind sheet, one set of GPT grades) and from experiment 5's saved arm A findings; building the sheet opened the store, but no row on it came from there -->

Same method as [experiment 11](experiment-11-deepseek-flash-1214-retest.md), with one judge instead of two.
Run and judged 2026-12-22, from a checkout pinned at `937ec58e7`.

**Verdict: stop at step 1. Keep the production configuration (arm A).** The rule, frozen before any spend, was: if
`gpt-5.6-terra` puts Mistral's false rate above 0.33, stop. It put it at 0.557. Step 2 (Claude judges and a full
comparison) was not run.

## Setup

| | |
|---|---|
| Question | Is Mistral 5 Flash good enough as a cold reviewer to earn a full comparison? |
| Changes | The same 19 wine-cellar-app and ai-organiser changes as experiment 11 |
| M (new) | `mistral-5-flash`, direct `api.mistral.ai`: 5 passes, union of 3 runs, 45,000-character units, `max_tokens` 65,536, no effort setting. 19/19 changes ran, 495 calls, 0 conformance misses, 1,462 findings |
| A | Experiment 5's saved September findings on the same 19 changes (236 findings), re-judged here |
| Blind sheet | 563 rows from 18 changes (M 438, A 125): every finding in the HIGH tier plus a 60-cluster medium sample. The 19th change (`60f200b9`, M found nothing) has no row |
| Judge | `gpt-5.6-terra` only, blind to arm. Scored with `scoreArms` over the exhaustively included rows |

## Result (measured)

| Arm | False rate, GPT | Real findings | Value | $/change | Eligible |
|---|---|---|---|---|---|
| A (production) | 0.305 (32/105) | 57 | 354.0 | $0.37 (experiment 5) | yes |
| **M (Mistral 5 Flash)** | **0.557 (127/228)** | 84 | 507.6 | $0.15 | **no** (`false-rate>0.33`) |

95% intervals for the false rate, resampling whole changes (2,000 resamples, seed fixed): M 0.38 to 0.66, A 0.11 to 0.49.
The interval for M lies wholly above 0.33, so unlike experiment 11 this is not a knife-edge call. Value: M 241 to 801,
A 191 to 520, which overlap; 19 changes cannot rank them on value. The rule is applied to the point estimate, as
frozen, and the interval is reported only.

**Cost:** 495 calls, $2.87 in the call ledger at list price ($0.21 in, $0.60 out per million), plus $0.04 for five
calls of an aborted first launch: $2.91, or $0.15 a change (derived). Nothing was billed that the ledger missed that
I know of, but the Mistral dashboard was not checked. GPT judging: tokens were not logged. Derived from experiment 5's
rate (about $2 to 3 for 1,551 rows), about $1 for 563 rows; the merge step's clustering calls are unmeasured. Both are far
below the $10 cap.

## What it shows

- **Mistral is thorough and cheap but noisy.** It raised 1,462 findings (A: 236), 388 of them LOW, and over half of its
  graded HIGH-tier rows were false. More real findings than A (84 against 57) came with 127 false alarms against 32.
- **Medium sample (not in the rates):** 60 clusters drawn from a pool of 664; the weighted accepted rate is 0.59 for M
  (95% interval 0.48 to 0.71). Only 9 sampled rows were A's, so A's figure (0.24, interval 0 to 0.64) is not informative.
- **A's rate on this sheet (0.305) matches its experiment 11 GPT figure (0.293)**, so the sheet and judge behaved as before.

## Limits

- One judge. Experiment 11 showed the two judges can differ by several points; here the margin (0.56 against 0.33) is
  well beyond that spread, but a second judge was not run, by design.
- The run was sharded across four concurrent processes (labels M1 to M4, disjoint changes) to fit the time, then merged
  into arm M and the ledger relabelled. A first single-process launch was killed after five calls and its rows kept out
  of the ledger. Findings are unaffected: each change was run by exactly one process.
- `mistral-5-flash` is an unversioned alias and the reply carries no fingerprint, so no snapshot pin could be applied
  (the DeepSeek arm has one).
- Mistral's reply is an array of thinking and text blocks. Only text blocks are parsed; a reply with none counts as a
  conformance miss. None occurred in 495 calls.
- Known-defect recall is not usable (1 of 30 matched, for both arms; only 4 of 30 known defects tie to these changes).
- The recipient policy had to permit `mistral` for ai-organiser and wine-cellar-app first (Louis approved 2026-12-22).

## Reopening this

A new Mistral Flash release, or a design that uses Mistral only as a second reviewer for extra findings. Either needs
its own pre-registered rule. Do not rerun this sheet in the hope of a figure under 0.33.
