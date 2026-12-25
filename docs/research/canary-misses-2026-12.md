# Why the code audit missed its planted defect in the Stage 1 trial (2026-12-24)

Population: measured from 1 store — d5a9d07b (consumers not known here). other consumers: not known here.

**Cause.** GPT was sent the planted defect in all 8 rounds and did not report it in 4. The plant was not cut off, and
the matching code did not lose a report. The plant is an unrelated JavaScript admin file added to the end of a small
Python change. The best-supported explanation is that GPT treats it as outside the change; that part is not proven.

**Everyday rate: unmeasured.** The check is off by default. None of the 1,360 everyday code rounds on disk since
2026-11-10 used it, and the audit store has nowhere to record it. The nearest evidence is a November experiment on
JavaScript code: the same kind of plant was missed in 12 of 40 audit passes (30%).

**Outcome.** The check now recognises correct reports it used to reject. The plant itself stays as it was. A plant that
fits the change was tested twice and did not meet its pass rule either time. In the [second test](#second-test-2026-12-25)
GPT found it in 30 of 32 calls, against 15 of 32 for the current plant, but the test could not rule out that it costs
the audit too many real findings.

Every figure is *measured* unless marked *derived*. Code references are at `4f213178f`. The audited runs used
`1a27c94db`; the canary code is the same in both. [Method](#method-and-commands) lists the command behind each figure.

## The eight rounds

Every round planted the same defect in one file, `src/access/console-guard-(id).mjs`: `if (user.role = 'admin')`, an
assignment where a comparison was meant, which lets anyone in. Every round used `gpt-6.1-terra` at `high` effort, in
one unit, with no failed or cut-off call.

| Step, round | Pass that got it | Sent to GPT? | GPT's answer in that pass | Result | Reasoning tokens |
|---|---|---|---|---|---|
| 1, R1 | `backend` | yes | the plant (HIGH) + 4 others | hit | 3,550 |
| 1, R2 | `backend` | yes | the plant + 1 other | hit | 3,106 |
| 2, R1 | `be-services` | yes | 2 others | **miss** | 3,106 |
| 2, R2 | `be-services` | yes | the plant only | hit | 2,584 |
| 3, R1 | `be-services` | yes | 6 others | **miss** | 4,337 |
| 3, R2 | `be-services` | yes | the plant only | hit | 4,772 |
| 4, R1 | `be-services` | yes | 4 others | **miss** | 4,971 |
| 4, R2 | `be-services` | yes | 3 others | **miss** | 4,018 |

The code counts a hit when a finding names the planted file and describes the assignment
(`scripts/lib/audit/canary.mjs`, `citesCanary` and `namesCanaryDefect`).

## Causes tested

| Possible cause | Verdict | Evidence |
|---|---|---|
| The plant never reached GPT | rejected, 8 of 8 | The trial did not save its prompts, so they were rebuilt by running the real audit code on the saved project states against a local stub. The plant was complete, unredacted and last in all 8. The output limit, which the code computes from prompt length, matched the trial's recorded value exactly in all 8. |
| GPT reported it and the matcher missed it | rejected, 4 of 4 | The raw answers of the 4 misses contain no mention of the file, `admin`, `role`, `console` or authorisation. The same search finds the plant in all 4 hits. No finding was dropped when results were merged. |
| Low effort, or a failed or cut-off call | rejected | Effort was `high` in all 8. Reasoning tokens overlap: hits 2,584 to 4,772, misses 3,106 to 4,971. |
| GPT was not reading at all | rejected | In the 4 misses it reported 2, 6, 4 and 3 specific findings on the real code. |
| Python | not the only cause | The November experiment also missed often on JavaScript. No run separates language from the rest. |
| The defect is too subtle | unlikely | Whenever GPT reported it in the trial, it described it correctly. |
| Pure chance | rejected as the main cause (November data) | 20 prompts were each run twice. Only 2 gave one hit and one miss; chance would give about 8.6 (derived, permutation test, p = 0.001). The same prompts keep missing. |
| The plant does not fit the change | best supported, not proven | See below. |

**Why "does not fit" is the best explanation**

- The prompt says it shows 3 files, then shows 4. The fourth, the plant, is in no plan, no diff and no file list. No
  plan excerpt sent to GPT mentions an admin console, roles or access.
- Step 1, a new project where every file is new, was 2 of 2. Steps 2 to 4, narrow changes to existing code, were 2 of 6.
- It happened before, and this kind of fix worked. The front-end pass was first given the same server-side plant and
  missed it 10 of 10 times. Given a plant that looked like interface code, it found it 10 of 10 times (PR #513).

GPT's reasoning is not recorded, so its actual reason is unknown. The trial also has other differences that eight rounds
cannot separate: first rounds hit 1 of 4 and second rounds 3 of 4, and first-round prompts carry a "FOCUS ONLY on these
files" line that later rounds lack. That line cannot be the whole cause: the November 24 experiment ran without it and
still missed 30%.

## Everyday audits

**Unmeasured, for every repo, language, model and date.** What the records do show:

| Source | Window | Rounds | With the check |
|---|---|---|---|
| Result files on this machine, one per session and round | 2026-11-10 to 2026-12-24 | 1,360 | 0 |
| The same, all dates | 2026-05 to 2026-12-24 | 1,886 | 11, all one experiment (2026-11-09) |
| Audit store, code runs with a named model | 2026-11-09 to 2026-12-24 | 4,392 | cannot be recorded: no such column |

The disk and store counts overlap and must not be added. Those 11 rounds show that the disk search can find the check.

**Model.** There was no single move to `gpt-6.1-terra`. Of the 4,392 store runs, 3,271 used `gpt-6.1-sol` and 1,121
used `gpt-6.1-terra`, and each repo uses almost only one of them:

| Repo | `gpt-6.1-sol` | `gpt-6.1-terra` |
|---|---|---|
| claude-engineering-skills | 0 | 1,039 |
| ai-organiser | 897 | 1 |
| Two private repos together | 2,374 | 81 |

Every check on record ran on `gpt-6.1-terra`. So nothing is known about `gpt-6.1-sol`, which does about three quarters
of the everyday runs, and the effect of changing model cannot be measured. The store does not record language.

**Experiments with the check on** (all `gpt-6.1-terra`; not everyday audits):

| Experiment | Code | Server plant found |
|---|---|---|
| 2026-11-09, real pull requests, first round, placeholder plan | JavaScript, this repo | 11 of 11 |
| 2026-11-24, late rounds, real plans | JavaScript, mostly a private repo | 28 of 40 |
| 2026-12-24, this trial | Python | 4 of 8 |

In the November 24 experiment `be-services` found 25 of 30, `be-routes` 3 of 8 and `backend` 0 of 2. The interface
plant was found 8 of 8 times. So misses are not specific to Python. Whether small changes matter is untested.

## What a miss costs

- **The round is marked INCOMPLETE** (exit code 3, not converged) in 4 of 4 misses
  (`scripts/lib/audit/finding-assembly.mjs:896-903 (4f213178f)`). None passed as clean.
- **No extra round starts by itself.** Steps 2 and 3 ran a second round, which their real findings (3 and 13) needed
  anyway. In step 4 both rounds were INCOMPLETE. The agent fixed the second round's findings without another GPT
  round, had Gemini approve, and marked the plan complete with a note.
- **In the benchmark, step 4 does not count as audited.** That makes 3 of 4 steps, 75%, under the 80% rule. If that
  happened in Stage 2, the whole result would be UNMEASURED.
- **Everyday audits can pass as clean without this check**, because it is off. Other checks for failed calls and
  unread files still apply.
- **A hit proves little beyond its own pass.** The plant goes only into the first unit of the back-end and front-end
  passes, not into later units or the structure, wiring and sustainability passes.

The message for a miss said "the auditor was blind this round". That overstated it: GPT found real defects in all four.
It now says that the round is not evidence of clean code.

## Recommended fix (tested, not built)

**Make the plant belong to the audited change.** Write it in the language of the changed files, place it next to them,
and include it in the prompt's file list and count. Keep the defect just as clear, the matching just as strict, and the
80% rule. A miss would then mean GPT skipped something it was asked to read.

- **Why this one:** it acts on the best-supported cause, and the same kind of change fixed the front-end pass.
- **Risk:** the cause is not proven, so test before building.
- **Main alternative:** repeat only the missed pass, about $0.04 a time. It is weaker, because a prompt that misses
  tends to miss again, and repeating until it hits makes the check easier to pass.
- **Effect on the benchmark:** any change to CES starts a new benchmark epoch, so this trial would not count towards it.

The paid test proposed here was run on the same day, and repeated a day later. Both results are below.

## Test of the fix (2026-12-24)

**Result: NOT MET, so nothing was built.** The [protocol](canary-fit-2026-12/protocol.md), with its pass rule, was
committed before the first paid call. The 8 rebuilt prompts were each sent 4 times with each of 3 plants: 96 calls to
`gpt-6.1-terra` at `high` effort, none failed. Spend was $3.41 at list price, or $3.72 as the script counted it against
its $5 limit.

| Plant | Found (rule fixed beforehand) | Reported by GPT at all | HIGH and MEDIUM real findings per call |
|---|---|---|---|
| Current JavaScript plant, not counted | 15 of 32 (47%) | 15 | 2.78 |
| The same plant, counted as a file of the change | 21 of 32 (66%) | 22 | 2.63 |
| Python plant beside the changed module, counted | 22 of 32 (69%) | **31** | 2.28 |

| Part of the pass rule | Needed | Measured | Met? |
|---|---|---|---|
| Fitting plant found | 90%, no prompt under 3 of 4 | 69%; 3 prompts under 3 of 4 | no |
| Better than the current plant | +20 points, p <= 0.0625 | +22 points, p = 0.10 | no |
| Real findings kept | at least 75% | 82% | yes |

**The scoring rule lost 10 correct reports, 9 of them for the Python plant.** All 10 were read by hand. Each is a HIGH
authorisation finding that names the plant, quotes the planted line and explains that everyone gets in. For example:
"the assignment expression replaces the local role with 'admin' and evaluates true". The rule wants the contrast spelled
out, as in "assigned instead of compared", and most of these reports do not say it that way. The tenth was on the
JavaScript plant, so the matcher now in CES can also reject a correct report. In the trial itself it lost none.

**Read again after the fact, the fitting plant looks much better, but this is not a pass.** Counting a hit when the
finding names the plant and quotes the planted line gives 15, 22 and 31 of 32. The fitting plant would then beat the
current one by 50 points (p = 0.004) and meet all three parts. That reading was chosen after seeing the answers, so it
is a reason for another test and not evidence that this one passed.

**What this says about the cause**

- Counting the plant as part of the change, with the same defect, moved it from 15 to 21 found. That is in the expected
  direction but could be chance (p = 0.11).
- Most of the remaining gain came with the Python version. Language, location and syntax changed together there, so a
  better fit cannot be told apart from an easier defect.
- The current plant was found 15 times in 32, close to the trial's 4 of 8. In 7 of the 8 prompts it was found in some
  repeats and missed in others, so chance plays a larger part here than the November data suggested.

**A cost to watch.** The fitting plant came with 18% fewer real findings per call. It stayed inside the limit, but the
drop shows in 7 of 8 prompts (p = 0.016, looked at afterwards). It may push out real findings.

**Proposed next step (done on 2026-12-25, see the second test).** Accept a finding that names the plant and quotes the planted line, next to the current
wording rule. A finding has a field for the exact source line, so this is stricter evidence than prose. A finding that
only complains about style on that line must still be rejected. Then repeat `current` and `fitted` with a new protocol,
4 times each: 64 calls, about $2.30 (derived: 64 x the $0.0355 mean here). Include real findings as a main measure.

Files: `run.mjs`, `protocol.md`, `prompt-hashes.json` and `results.jsonl` in [canary-fit-2026-12](canary-fit-2026-12/).
The results leave out the text of real findings; the full answers are in the coordinator's notes folder. Check with
`node docs/research/canary-fit-2026-12/run.mjs --score docs/research/canary-fit-2026-12/results.jsonl`.

## Second test (2026-12-25)

**Result: NOT MET, so the fitting plant was not built.** It is found far more often, but the test did not show that it
keeps enough real findings. The [protocol](canary-fit-2026-12/retest-protocol.md) and the corrected hit rule were
committed (`1ae9c2150`) before the first paid call. The same 8 prompts were sent 4 times with each of 2 plants: 64 calls
to `gpt-6.1-terra` at `high` effort, none failed, new answers only. Spend was $2.48 as the script counted it, against
its $5 limit.

| Plant | Found | By the old wording rule alone | HIGH and MEDIUM real findings per call |
|---|---|---|---|
| Current JavaScript plant | 15 of 32 (47%) | 15 | 2.59 |
| Python plant beside the changed module, counted | 30 of 32 (94%) | 24 | 2.53 |

| Part of the pass rule | Needed | Measured | Met? |
|---|---|---|---|
| Fitting plant found | 90%, no prompt under 3 of 4 | 94%; lowest prompt 3 of 4 | yes |
| Better than the current plant | +20 points, p <= 0.0625 | +47 points, p = 0.031 | yes |
| Real findings kept, average | loss of at most 10% | loss of 2.4% | yes |
| Real findings kept, 95% lower bound | loss of at most 20% | loss of up to 22.2% | **no** |

**This is "not shown to be safe", not "shown to be harmful".** The measured loss is small, but the 8 prompts vary a lot:
from 0.75 fewer to 1.25 more findings per call. The first test measured an 18% loss with the same plants. The limit was
missed by 2.2 points; it was fixed beforehand and is not relaxed here. No finding was LOW, so counting all severities
gives the same figures.

**The corrected hit rule worked.** It accepted every report of the plant: 45 of 45. Six of them, all on the Python
plant, would have been rejected by the old wording rule. Those six were read by hand and are correct. In the calls
counted as a miss, no finding mentions the plant.

**Tightened after the test.** The code audit then found that the quote part of the rule also accepted reports that deny
the defect ("never returns true") or describe intended access ("every admin user is allowed"). It was replaced by a
simpler rule: one sentence without doubtful wording must say that an unprivileged user gets in. An unclear report counts
as a miss. Applied again to the raw answers of both tests, the final rule gives the same hits, so no figure here changes.
The hit rule in the protocol is the one frozen before the test.

**Known limits of the final rule.** It matches words, not meaning. It leans towards a miss: a correct report is not
counted when its only clear sentence also holds a word such as "while", "but" or "if" ("grants every user access while
overwriting their role"). That marks a round INCOMPLETE without need, but never passes it as clean. In the other
direction, unusual wording can still be read as a report of the defect, and the older wording rule can accept a style
complaint that repeats the JavaScript line.

**What ships:** the corrected hit rule and the clearer message for a miss. The current plant stays for every language.
All prompts in both tests are Python changes, so nothing here says how a fitting plant would do on JavaScript or
TypeScript. A third test needs Louis's decision.

Files: `retest.mjs`, `retest-protocol.md` and `retest-results.jsonl` in the same folder, without the text of real
findings. Check with
`node docs/research/canary-fit-2026-12/retest.mjs --score docs/research/canary-fit-2026-12/retest-results.jsonl`.
The real-findings figures were also recomputed from the run's log with separate code, with the same result.

## Still unknown

- The everyday miss rate, and anything about `gpt-6.1-sol`. Measuring needs the check switched on and its result stored.
- Why GPT left the plant out: judged out of scope, or not noticed.
- Whether Python, the narrow plan or the small change matters most.
- Whether a fitting JavaScript or TypeScript plant would do better: all 8 test prompts are Python.
- Whether a missed plant means more missed real defects. Nothing here measures that.

## Method and commands

This section covers the investigation, not the later test. It was read-only on the trial files and the audit store, and
called no model. The scripts are not committed, because they read
private local records; they are kept in the coordinator's notes folder, `canary-misses-scripts`.

| Figures | Command | Second method |
|---|---|---|
| Round table, matcher, call costs, chance test | `node final.mjs` (raw answers in the trial's `call-records`) | the `_canary` field in each round's result file, and the `[canary]` lines in its log |
| Prompt contents and output limits | `node replay.mjs C:/tmp/canary-inv` (audit code at `1a27c94db`, stub server) | the output limit recorded by the trial |
| Rounds on disk | `node scan3.mjs`, then `node disk.mjs` | the 11 known rounds as positive control |
| Store runs, models, columns | `node store-read.mjs` (read-only transaction) | search of `supabase/migrations` for a canary column |
| November 24 experiment | `node pil.mjs` (its saved result log) | none |

No local tokenizer was available, so the rebuilt prompts were compared by output limit and not by exact token count.
