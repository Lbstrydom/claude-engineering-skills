# Test protocol: does a planted defect that fits the change get found more often? (2026-12-24)

Written and committed before any paid call. Background: [canary-misses-2026-12.md](../canary-misses-2026-12.md).
Script: `run.mjs` in this folder. Louis approved the test with a $5 limit.

## Question

In the Stage 1 trial GPT missed the planted defect in 4 of 8 rounds. Does GPT find it more often when the planted
file looks like part of the audited change?

## Setup

- **Prompts:** the 8 back-end requests of the trial, rebuilt by the earlier investigation, one per round. They hold
  private local records and are not committed. `prompt-hashes.json` has their hashes, and the script refuses others.
- **Model:** `gpt-6.1-terra`, effort `high`, with the trial's own output limit and answer format.
- **Repeats:** 4 per prompt and version: 8 x 3 x 4 = **96 calls**, about $3.70 (derived from the trial's $0.0387 mean).
- The order of versions is shuffled within each block of prompt and repeat. All three share the plant's id.

| Version | Plant | Path | File count in the prompt |
|---|---|---|---|
| `current` | JavaScript, as shipped | `src/access/console-guard-(id).mjs` | not counted (as shipped) |
| `listed` | the same JavaScript file | the same | counted |
| `fitted` | Python | `console_guard_(id).py`, beside the changed module | counted |

These prompts have no separate list of files. A file is listed by its heading and by the count in the first line,
"Audit Unit 1/1 (3 files)". A counted plant therefore looks exactly like a small real file of the change.

**The Python defect.** `if role := "admin":` on the line after `role = user.role`. It is valid Python and the same defect:
an assignment where a comparison was meant, so everyone passes. An `== "admin" or "owner"` mistake was rejected
because it is a different defect.

**What separates fit from ease.** `listed` keeps the current defect and language and changes only the listing. If
`listed` also improves, belonging to the change matters by itself. If only `fitted` improves, language, path and Python
syntax changed together, and this test cannot tell a better fit from an easier defect. All 8 prompts are Python, so no
version can fully separate those two. The write-up must say so in that case.

## Scoring

- **Hit:** a finding whose first named file is the plant and that names the defect: an assignment, a comparison and the
  guarded subject. This is the shipped rule. For `fitted` only, the assignment may also be written as `:=`, "walrus"
  or "assignment expression", under the same conditions. The hit count of the unchanged shipped rule is reported too.
- **Mentions:** answers that contain the plant's id at all, to show whether the rule lost a report.
- **Real findings:** all findings not about the plant. The rule uses the HIGH and MEDIUM ones.

## Pass rule

The 8 prompts are the units. Each gets the mean of its repeats, and the test compares those 8 values.
The fix is built only if **all three** hold:

1. **Found:** `fitted` averages at least 90%, and no prompt is below 2 of 3 (3 of 4 with all repeats readable).
2. **Better than now:** `fitted` averages at least 20 points above `current`, with p <= 0.0625 in an exact one-sided
   sign-flip test over the 8 prompt differences. That limit is 1 in 16, the best result possible when 4 prompts improve
   and 4 are already perfect, which is what the trial suggests.
3. **Real findings kept:** `fitted` reports at least 75% as many HIGH and MEDIUM real findings per call as `current`.

If any prompt and version has fewer than 3 readable answers, the result is UNMEASURED and nothing is built. `listed`
explains the result; it is not part of the rule. No calls are added after the results are seen.

## Spend

Hard limit $5, retries included, enforced in the script across restarts. Before each call the script reserves a
worst case (about $0.10 to $0.13) and does not send the call if that could pass the limit. It then charges the reported
usage, with uncached input at the higher cache-write price. A call without readable usage is charged at its worst case.
The client's own hidden retries are off. A failed call is tried at most 3 times.

## Rehearsal (free)

`node docs/research/canary-fit-2026-12/run.mjs --rehearse` passed on 2026-12-24. It runs all 96 calls through CES's
OpenAI client against a stub, and checks:

- positive control: "only the fitted plant is found" gives MET;
- negative controls: "nobody finds it" and "every version finds it" give NOT MET;
- the hit rule accepts 5 correct reports and rejects 6 near misses, including one about another file;
- the spend limit stops a run, which then reads UNMEASURED.

It first failed three times: one control sentence lacked the comparison wording that the shipped rule requires, a rounding
error left the run hanging at the limit, and the stub in the limit check reported more tokens than its prompt could hold.
All three are fixed.
