# CES benchmark: deviations

Append-only (plan §C10). Each entry names the freeze and epoch it happened under, and goes to Louis before the next paid run.

## 2026-12-24 12:02 UTC: the first start of Stage 1 stopped itself before any paid call

- **Freeze**: `95687472505394bb9672190738262189c7bf763db5cb4543003a1a43e442024c`, epoch 1.
- **What happened**: `run --stage 1 --cap 50` checked the freeze (unchanged), then scored the known-good and the deliberately broken solution, as C4 asks. Neither got a score, so the command stopped with "the controls failed".
- **Spent**: $0. The gateway was never started, so no key was read or used. No run was opened and no row exists.
- **Cause**: the scorer fetches its test tools through the gateway, and the command started the gateway only after this check. The free checks start the gateway first, so they could not see it. The new free check `paid-path` runs the paid command itself: it fails on the old order and passes on the new one.
- **Changed**: the gateway starts first. The same review of the paid path found two more gaps, also closed: each key is now looked up at its provider, for free, before anything else, and a key that is not accepted stops the command; and the command reports its progress twice a minute, which also keeps the machine lease alive during long silent steps.
- **Not changed**: model, prompts, limits, problem, spending caps, scoring and decision rules. The epoch stays 1, because no row was made under the old code.
- **Records**: the failed start's files are kept outside the repo, in `stage-1-failed-start-2026-12-24T1202Z` in the output folder. They were moved out of `stage-1`, because the report would otherwise count that failed check against the real trial.
- **Follow-up**: all free checks were run again (13 of 13 passed) and a new freeze was made: `564881770a70c1309f79e4f1c21e60e29e75a7083aedd6e453c8c558f412adf7`. It differs from the old one only in the three changed code files, the check results and the date. That needed the old `freeze.json` removed first, which the rules allow only while nothing paid has run.
