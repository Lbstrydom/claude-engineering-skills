# Bare-only check of the solve rate (2026-12-26)

Question: does plain Claude Code solve enough full steps for Stage 2 to be worth running?

## Verdict under the registered rule: unclear

Only **1 of the 5 problems completed**. The rule needs 4. Three runs hit a cap and one never started.
The check did not answer the question.

The rule and the caps were committed before any paid call (see
[the plan](../../plans/ces-benchmark.md), "Bare-only check"). Neither was changed afterwards.

Spend: **$8.31** of the $10.00 cap (measured by the gateway ledger, no unreadable calls).
No further run is planned from this work.

## Results

One run per problem, so every figure here is rough. Rows: [bare-check-rows.jsonl](bare-check-rows.jsonl).
Gateway access: [bare-check-access.jsonl](bare-check-access.jsonl).

| Problem | Steps | State | Solved in full (ISO) | Core | Partial | Cost | Cost per step | Minutes per step |
|---|---|---|---|---|---|---|---|---|
| xjq | 5 | complete | 5 of 5 | 100% | 100% | $1.26 | $0.25 | 0.99 |
| trajectory_api | 5 | capped in step 4 (run cap) | 0 of 4 | 60% | 72% | $3.79 | $0.76 | 5.2 |
| eve_jump_planner | 3 | capped in step 2 or 3 (run cap) | 0 of 3 | 67% | 73% | $1.84 | $0.61 | 5.0 |
| eve_route_planner | 3 | capped (the $10 stage cap) | 1 of 2 | 67% | 61% | $1.41 | $0.47 | 4.0 |
| dag_execution | 3 | not started (money) | none | none | none | $0 | none | none |

Core and partial for a capped problem are shares of all its steps, with an unreached step counted as zero.
Cost and minutes per step divide by all the problem's steps, reached or not.

The main figure (share of steps solved in full, over completed problems) is 100%, from `xjq` alone.
It says nothing about the rule's thresholds.

As a description only, outside the rule: of the 14 steps that were scored, 6 were solved in full.
That includes steps cut off by a cap, so it is not a solve rate.

## Why the caps bit

The run cap was $0.90 per step: $4.50 for a 5-step problem and $2.70 for a 3-step one. It was set from
the trial's cost of about $0.35 per step. The medium problems here cost much more: single steps ran 5 to
17 minutes, and one step alone cost $2.68. The cap was too low for them. A capped run is left out of the
main figure, as registered, so it is not counted as a failure to solve.

`eve_jump_planner` step 3 ran for 0.1 minutes: it was in effect never attempted.

## Failing tests against the task text

Read after all runs had ended. These are one reader's judgements, not a second-checked count.
Counts are distinct tests, each counted once across steps.

| Problem | Failing tests | Test asks for something the text does not say, or goes against it | Plain Claude's own miss | Not attempted (cap) | Unclear |
|---|---|---|---|---|---|
| xjq | 0 | 0 | 0 | 0 | 0 |
| trajectory_api | 70 | see below | see below | 0 | 0 |
| eve_jump_planner | 15 | 3 | 0 | 12 | 0 |
| eve_route_planner | 4 | 1 | 1 | 0 | 2 |

**eve_jump_planner.** All three failures in attempted work look like the same thing. The text ranks
routes "Min Jumps > Min Time Waiting > Total Trip LY". In each case the expected route waits longer than
the route Claude printed (for example 00:10 against 00:07), and has a shorter distance. So the expected
answer seems to rank distance above waiting. This rests on Claude's printed waiting times being right,
which was not recomputed.

**eve_route_planner.**
- Against the text: in `multi_hop` the expected route makes two trips and takes 00:07. Claude's single
  trip fits the hold and takes 00:05. The text never says what trips should be chosen to minimise.
- Claude's miss: in `zz_wait` the text allows waiting out the gate lock, and Claude took a route of
  18:40 instead of 08:03.
- Unclear: `many_stops` (two routes, and the text does not say which measure picks one) and
  `same_location_waypoint` (two loads printed as one line).

**trajectory_api.** 65 of the 70 come from one rule: "If any assistant steps exist, at least one assistant
step must appear before the end of the trajectory." In the last scored step:
- 20 are creations the service rejected because the only assistant step was the last one. Another test
  requires exactly that rejection, so the tests disagree with each other. **No reading passes both.**
- 6 are creations with no assistant step at all. Rejecting these is Claude's miss: the text says
  "if any". The step 2 text repeats the rule without those two words.
- 39 are later requests that failed because those records were never created.

The other 5: one is the opposite case of the same rule, in step 1 only; three are request-size tests that
timed out (the text does ask for a 413 answer, so Claude's miss); one expects `field_path: null` for an
invalid grammar, which the text does not state.

This matters for any Stage 2: on some steps, "solved in full" cannot be reached by following the task
text, for either side.

## What changed in shared code

The Bare-only mode reuses the gateway, ledger, lock, scorer, controls and key search. Three shared files
changed, so the Stage 1 `freeze.json` no longer matches the code and Stage 2 would need a new epoch
(already required by §C9):

- `scripts/ces-benchmark.mjs`: the `bare-check` command and its own folder, cap and rows.
- `scripts/lib/ces-benchmark/stage0.mjs`: a free check of the paid path for this mode.
- `scripts/lib/ces-benchmark/rows.mjs`: a fix. Package versions were compared as whole lists across
  problems, which differ because each problem has its own test dependencies. It now compares each shared
  package across problems, and the whole list within one problem. The old rule would also have voided
  Stage 2.

The Stage 1 contract, its rows and its output folders were not touched. No Stage 2 problem was opened,
run or scored.

## Checks, and what was not verified

- Before the paid run: all free checks passed, including this mode's paid path on stub providers; prices
  matched Anthropic's published table; both controls behaved as expected before and at the end.
- Code audit: three GPT rounds (last one clean) and the Gemini final review (approve).
- Not verified: spend against the provider's own billing page; the lint tool did not run inside the audit;
  `status:integrity:gate` is not measured by the local preflight.
- One run per problem. Nothing here estimates how much a second run would differ.

## Reading of this, outside the rule

Another check of this kind would need a much higher cap per run (the medium problems used $0.47 to $0.76
per step before being cut off, so their true cost is higher), and a way to handle steps whose tests
cannot be passed from the task text. That is a new decision, with new spend.
