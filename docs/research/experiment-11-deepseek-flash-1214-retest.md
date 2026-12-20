# Experiment 11: DeepSeek V4.1 Flash 1214 retest, step 1

<!-- population: not-store-derived — every figure comes from the pinned run's own files (findings, call ledger, blind sheet, two sets of grades) and from experiment 5's saved findings; building the sheet opened the store, but no row on it came from there -->

Follows [experiment 5](experiment-5-reviewer-cost-value.md), where the earlier DeepSeek Flash (arm E) was ineligible.
Run and judged 2026-12-20, in one sitting, from a checkout pinned at `f8d429da4`.

**Verdict: stop at step 1. Keep the production configuration (arm A).** The rule, frozen before any spend, was: if
either judge puts the new Flash's false rate above 0.33, stop. Both did, narrowly: 0.340 and 0.353. Step 2 (a full
comparison) was not run.

## Setup

| | |
|---|---|
| Question | Is the new Flash good enough as a cold reviewer to earn a full comparison? |
| Changes | The 19 wine-cellar-app and ai-organiser entries of experiment 5's corpus |
| E2 (new) | `deepseek-flash`, now serving V4.1-Flash-1214: 5 passes, union of 3 runs, effort max, 45,000-character units, direct API. 19/19 changes ran, 495 calls (2 gave no usable output) |
| A and E | Their saved September findings on the same 19 changes, re-judged here |
| Blind sheet | 611 rows from 18 changes (E2 295, E 198, A 118): every finding in the HIGH tier plus a medium sample. The 19th change had no row on the sheet |
| Judges | Claude (three fresh sessions, a third of the changes each, reading the code at each commit) and `gpt-5.6-terra`. Neither saw the arm or the other's grades |

## Result (measured)

Scored with `scoreArms`, over the rows included exhaustively. The medium-sample rows are graded but not in these rates.

| Arm | False rate, Claude | False rate, GPT | Real findings, Claude / GPT | Value, Claude / GPT | Eligible |
|---|---|---|---|---|---|
| A (production) | 0.306 (26/85) | 0.293 (29/99) | 48 / 52 | 313.6 / 332.8 | both judges |
| E (old Flash) | 0.413 (38/92) | 0.507 (69/136) | 41 / 47 | 277.2 / 315.4 | neither |
| **E2 (new Flash)** | **0.340 (34/100)** | **0.353 (53/150)** | 59 / 75 | 403.2 / 485.0 | **neither** |

95% intervals for E2's false rate, resampling whole changes: 0.22 to 0.48 (Claude), 0.21 to 0.49 (GPT). For A: 0.15
to 0.47 and 0.11 to 0.45. Nineteen changes cannot separate E2 from A, or from the limit. The rule is applied to the
point estimate, as frozen.

**Cost:** $4.86 in the call ledger at peak prices, $0.26 a change, against $0.37 for A in experiment 5. The run was
wholly off-peak, where the list price is half.

## What it shows

- **The new Flash did better than the old one on the same sheet**, for both judges: fewer false alarms and more real
  findings. Prompts and runner also changed since September, so this does not prove that the model alone improved.
- **It finds different things from A.** Of E2's real findings, 33 of 59 (Claude) and 48 of 75 (GPT) were not found by A.
  A in turn found 22 and 25 that E2 missed. This was not a pre-registered measure and decides nothing.
- **Volume is the practical cost.** E2 wrote 2,364 findings on 19 changes; A wrote 236.

## Limits

- The two judges gave the same label to 345 of 611 rows, and agreed on real or not real for 506.
- The proposed grouping of duplicates partly fell back to text matching, as in experiment 5. Both judges then set the
  grouping themselves, and their different groupings explain the different totals.
- Four HIGH rows the GPT judge accepted carry no proof.
- Known-defect recall is not usable here: only 4 of the 30 known defects are tied to one of these 19 changes.

## Reopening this

A new Flash release, or a design that uses a second reviewer for extra findings instead of as a replacement. Either
needs its own pre-registered rule. Do not rerun this sheet in the hope of a figure under 0.33.
