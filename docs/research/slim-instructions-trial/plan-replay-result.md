# Plan replay result (2026-12-19)

Design: [plan-replay-design.md](plan-replay-design.md), frozen before the runs. 26 of 26 runs done on `gemini-4-neon`, spend **$5.19** (cap $10), one head (`a713362336e9`). Per-run figures are in the run's `.audit/plan-replay/` (gitignored).

| Test | Result |
|---|---|
| Verdict | All 26 runs APPROVE. 0 of 9 plans differ; 0 of 4 today-against-today pairs differ. Not worse, but a weak test: nothing in this sample was ever not-APPROVE. |
| New findings | today 2, compact 6 over the 9 plans (noise 0.75 per pair). Compact found more, not fewer. Not read by a person, so not known to be valid. |
| False "missing" claims | 0 in both arms (mechanical flag; none to read). |
| Cost | median $0.241 today, $0.193 compact: **20% less**. |
| Outcome by the frozen rule | **not worse**; saving above the 10% line. |

Limits: 9 plans and one repeat rules out a large loss, not a small one. All plans came back APPROVE, so a compact input that hides real problems is not tested. The 4 extra compact findings are unjudged.

Code change to switch plan reviews on (not made): `scripts/lib/final-review/input-profile.mjs` rejects `auditMode !== 'code'`; allow `plan` (round 1/none, same other conditions), plus tests for plan accepted, plan round 2 and adjudicator still refused. `gemini-review.mjs` already keeps the plan prompt on the compact input (commit 7345a2877, tested).
