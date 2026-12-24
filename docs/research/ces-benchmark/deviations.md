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
- **Follow-up**: all free checks were run again (13 of 13 passed) and a new freeze was made: `72b084a6a0608000ecbf76a284208ff9d5d7b29434aaeb6520dca0cee77bbdea`. It differs from the old one only in the three changed code files, the check results and the date. That needed the old `freeze.json` removed first, which the rules allow only while nothing paid has run.

### Follow-up to the entry above (added 2026-12-24, with the Stage 1 results)

Louis was told about this deviation and approved it, together with the paid trial, before the next start. The approval was held back from this file until now because the setup was frozen.

## 2026-12-24 16:47 UTC: the second start of Stage 1 was stopped by hand

- **Freeze**: `72b084a6a0608000ecbf76a284208ff9d5d7b29434aaeb6520dca0cee77bbdea`, epoch 1.
- **What happened**: the first paid Google call (16:38:12 UTC) was refused: HTTP 429, "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.1-pro". The Google key was on the free tier, which allows no calls to that model. The free key check cannot see this: it had answered "accepted".
- **Effect**: CES dropped the Google key and used `claude-opus-5-6` for the final review of the plan and of the code in step 1. That is not the pinned reviewer (D11). The harness would have accepted the run.
- **Stopped**: by hand at 16:47 UTC, early in step 2 of `ces-1`. No Bare run had started and no score exists. The stop came nine minutes after the refusal because the operator's monitor did not report HTTP 429; it does now.
- **Spent**: $4.01 measured, $7.34 booked (the call cut off by the stop is charged at its worst case).
- **Restart**: Louis turned on billing for the key's project. One real call to `gemini-3.1-pro-preview` through the gateway was refused at 17:21 UTC and answered at 17:24 UTC ($0.0012). The trial then started from the beginning at 17:25 UTC with the same $50 cap. Together with the stopped attempt it could reach $57.34, inside the $60 Louis had approved.
- **Changed**: nothing in the frozen setup. The stopped attempt's folder was moved out of `stage-1` to `stage-1-stopped-2026-12-24T1647Z`, so its spend is not in the trial's ledger; it is counted in `docs/research/ces-benchmark/stage-1.md`.
- **Follow-up, before Stage 2**: make the harness reject a run whose reviewer is missing or replaced, and make one small paid call to each provider before a stage.
