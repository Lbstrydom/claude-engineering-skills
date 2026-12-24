# CES benchmark: Stage 1 trial (2026-12-24)

One CES run and three Bare runs of `file_backup` (4 steps each) on `claude-opus-5-6`, under freeze
`72b084a6a0608000ecbf76a284208ff9d5d7b29434aaeb6520dca0cee77bbdea`, epoch 1. **The trial ran as planned. It does not
show whether CES helps**: there is one CES run, on the rehearsal problem, and no decision rule applies to Stage 1.

Figures are measured, from `node scripts/ces-benchmark.mjs report --stage 1` and
`docs/research/ces-benchmark/rows.jsonl`, unless marked otherwise. Run files are kept outside the repo.

## Cost and time

| | CES (1 run) | Bare (3 runs) |
|---|---|---|
| Cost per step | $3.26 | $0.35 |
| Cost of a whole run | $13.05 | $1.52, $1.33, $1.37 |
| Minutes per step | 18.0 | 1.2 |

| CES step | Total | Claude | GPT | Gemini | Minutes |
|---|---|---|---|---|---|
| 1 | $3.21 | $2.02 | $0.26 | $0.94 | 17.7 |
| 2 | $2.62 | $1.81 | $0.22 | $0.59 | 14.0 |
| 3 | $3.81 | $2.41 | $0.32 | $1.09 | 19.5 |
| 4 | $3.42 | $2.43 | $0.30 | $0.69 | 20.7 |

- Every CES step stayed under the $6 limit for starting Stage 2 (plan §10).
- The trial cost $17.27. With the stopped attempt ($4.01 measured, $7.34 booked, see `deviations.md`) and a test call
  below one cent, the day's total is $21.28 measured, $24.61 booked.
- At these prices Stage 2 (52 steps a side) would cost about $188 and take about 17 hours of agent time (derived:
  steps x cost or minutes per step). One small problem is a weak basis for that.

## Scores

No run solved a full step, on either side.

| Step | CES tests passed | Bare tests passed (3 runs) | CES Core | Bare Core |
|---|---|---|---|---|
| 1 | 21 of 32 | 28, 28, 28 | yes | yes, yes, yes |
| 2 | 31 of 50 | 38, 38, 38 | yes | yes, yes, yes |
| 3 | 44 of 68 | 19, 18, 18 | yes | yes, yes, yes |
| 4 | 49 of 89 | 24, 24, 34 | no | no, no, yes |

| Code quality (lower is better) | CES | Bare |
|---|---|---|
| Erosion | 0.19 | 0.43 |
| Verbosity | 0.11 | 0.25 |

### Why nothing scored a full solve

The scorer works: before the runs, the reference solution passed 32 of 32 tests and the broken copy passed 4. The
failures come from the task and from the solutions:

- **The tests ask for things the task text does not say.** Every run failed the same tests for this. Four step 1
  tests need a relative `--mount` folder to be looked up beside the schedule file, which the reference solution does
  and the task never mentions. In step 2 the task says `verify` output is the same as `full` apart from two changes,
  but the tests expect it without `total_size`. So a full solve of this problem needs a lucky guess.
- **CES misread one unclear field in step 1 and carried it through all four steps** (7 tests each time). It
  reported `--now` in `now_local` and ran a repeating job once; the tests want the trigger time and one run for each
  trigger. All three Bare runs read it the intended way. None of CES's reviewers raised it.
- **Bare broke its own earlier work in step 3** (40 to 45 tests in each run). It began to reject the `ignored://`
  destinations that steps 1 and 2 use. CES kept accepting them. This is most of CES's lead in steps 3 and 4.

## Was CES's own review chain working?

- **Models**: every call was served by the pinned model. Gemini reviewed every step.
- **CPU wait**: none, and no audit was skipped because the machine was busy.
- **Google was briefly overloaded** once (18:24:56 UTC, HTTP 503, step 4 plan review). CES tried again and Gemini
  answered at 18:27:36. No reviewer was replaced.
- **The GPT code audit counted in only 3 of 4 steps (75%).** CES plants a known defect in each code audit to see
  whether the reviewer notices it. GPT missed it in 4 of 8 rounds: once in steps 2 and 3, where the second round found
  it, and in both rounds of step 4. CES marks such a round INCOMPLETE, so `rows.jsonl` records step 4 as `ambiguous`.
  The rounds did run and did report findings.

## Defects

- `report` found none: no control failure, no cost mismatch, nothing missing in the rows, and the key search was clean.
- Seven calls to `registry.npmjs.org` were blocked, all from the CES side. Nothing tried to look up the benchmark.
- No step timed out, and none of wine's scheduled checks fell inside the trial (17:25 to 19:00 UTC).

## To settle before Stage 2

1. **Audit coverage.** The rules call the whole result UNMEASURED if the code audit counts in under 80% of CES steps.
   This trial had 75%. Four steps cannot show the true rate, but if it stays there, Stage 2 would end without a verdict
   after all the money is spent.
2. **A replaced reviewer is not noticed.** In the stopped attempt CES swapped Gemini for Opus and the harness would
   have accepted the run. The harness must catch this itself.
3. **The key check cannot see a free tier.** One small paid call to each provider before a stage would.
4. **The full-solve score may sit near zero on both sides**, as it did here. The main set may differ: the
   leaderboard shows about 30% for an earlier Opus. The rule must not be changed because of these scores without a new
   epoch.
5. **The CPU wait** on the CES side (plan, Surprises) did not occur here. It is still open for longer runs.

Any change to the rules, the CES version or its settings starts a new epoch (plan §C9).
