# Protocol of the second test: the fitted plant, scored by a corrected hit rule (2026-12-25)

Written and committed before any paid call. Script: `retest.mjs` in this folder. The first test and its result:
[canary-misses-2026-12.md](../canary-misses-2026-12.md).

## Why a second test

The first test's hit rule wanted certain words ("instead of comparing"). It rejected 10 correct reports, 9 of them about
the fitted plant. The rule has been corrected in `scripts/lib/audit/canary.mjs`, so this test asks the same question again
with **new answers only**. The old answers shaped the new rule, so they cannot count as evidence for it.

## Setup

- **Versions:** `current` (JavaScript, as shipped) and `fitted` (Python, beside the changed module, counted in the file
  count), exactly as in [protocol.md](protocol.md). `listed` is dropped.
- **Prompts:** the same 8, checked against `prompt-hashes.json`. **Model:** `gpt-6.1-terra`, effort `high`.
- **Repeats:** 4 per prompt and version: 8 x 2 x 4 = **64 calls**, about $2.50 (derived from the trial's $0.0387 mean).
- New seeds (`canary-retest:`), so every plant has a new name. The order within each pair is shuffled.

## Hit rule (the shipped one, the same for both versions)

A hit is a finding whose first named file is the plant, and either:

1. **by wording** (unchanged): it names an assignment used as the comparison, or
2. **by quote** (new): `lineQuote` holds the whole planted line, and `detail` says both what is wrong (an assignment, or
   a check that is always true or ignores the role) and what follows (the wrong people get in, or the check always passes).

Sentences about what could happen, or about people being kept out, do not count. `risk` and `recommendation` do not count.
Tests cover the 10 rejected reports, 13 near misses that quote the planted line, and quotes of other lines or files. Every
near miss is accepted when the part of the rule that rejects it is removed.

Known weakness, not changed here: the wording rule can accept a style complaint that repeats the JavaScript line in its
text. That can only favour `current`.

## Pass rule

The 8 prompts are the units; each gets the mean of its repeats. The fitted plant is built only if **all three** hold.

1. **Found:** `fitted` averages at least 90%, and no prompt is below 2 of 3 (3 of 4 with all repeats readable).
2. **Better than now:** `fitted` averages at least 20 points above `current`, with p <= 0.0625 in an exact one-sided
   sign-flip test over the 8 prompt differences.
3. **Real findings kept:** HIGH and MEDIUM findings per call, not about the plant. Both must hold:
   - the average is at most **10%** below `current`;
   - the one-sided 95% lower bound of the change is no worse than **-20%** (paired t over the 8 prompt differences,
     7 degrees of freedom, relative to the measured `current` mean).

If any prompt and version has fewer than 3 readable answers, the result is UNMEASURED and nothing is built.

### Why those limits for real findings

The plant only tells us whether the reviewer is awake. Finding real defects is the audit's purpose, so a plant that costs
more than 1 real finding in 10 is not worth having. The second part handles uncertainty: a small measured loss does not
pass when the data still allow a loss of more than one fifth.

This is stricter than the first test's rule (at least 75% kept). The first run's 18% loss would fail both parts. From that
run's spread (standard error about 6% of the mean), the chance of passing part 3 is about 93% if the true loss is 0,
about 45% at 10% and about 7% at 18% (derived, normal approximation). So a fail here can also mean "not shown to be safe";
the write-up must say which.

The change in all real findings, including LOW, is reported beside it and does not decide.

## Spend

Hard limit **$5** for this test, new and separate from the first, retries included, enforced across restarts as in the
first protocol: a worst case is reserved before each call. No calls are added after results are seen, and there is no third
test without Louis.

## Rehearsal (free)

`node docs/research/canary-fit-2026-12/retest.mjs --rehearse` passed on 2026-12-25. Through CES's OpenAI client and a stub:

- MET when only `fitted` is found, also with an even 10% loss of real findings;
- NOT MET when nobody finds it, when both do, when `fitted` only draws style complaints, when 20% of real findings are
  lost, and when 10% are lost too unevenly to trust;
- the spend limit stops a run, which then reads UNMEASURED.
