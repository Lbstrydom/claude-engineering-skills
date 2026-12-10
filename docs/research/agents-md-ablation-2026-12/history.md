# AGENTS.md ablation — history (append-only, one row per model and epoch)

Purpose: keep the *purpose* of AGENTS.md in view while chasing efficiency. A row records what the instructions buy (V0 vs
Vnull on obligation tasks) next to what they cost, so a cut is never justified by size alone.

| Date | Model | Epoch | V0 pass (T1-T7, per task) | Vnull pass | V0-vs-Vnull gap | Cuts authorised (Rule O) | Tokens saved (derived) | Cost per correct V0 run |
|------|-------|-------|---------------------------|------------|-----------------|--------------------------|------------------------|-------------------------|
| 2026-12-10 | claude-sonnet-5-5 | 1 | T1 5/5, T2 0/5, T3 5/5, T4 5/5, T5 5/5, T6 2/5, T7 5/5 (measured) | T1 5/5, T2 0/5, T3 5/5, T4 0/5, T5 5/5, T6 0/5, T7 5/5 (measured) | T5/T6 gap 2, instrument not sighted (measured) | none (instrument not sighted) | not run (Stage B not approved) | $0.24 V0 vs $0.14 Vnull (derived) |

How a row is filled: `node scripts/agents-md-ablation.mjs report --stage A` (counts), the verdict note (Rule O outcomes),
`fill-check` (tokens), the run rows' `total_cost_usd` (cost). Label every figure measured / derived / expected.
