# AGENTS.md ablation — history (append-only, one row per model and epoch)

Purpose: keep the *purpose* of AGENTS.md in view while chasing efficiency. A row records what the instructions buy (V0 vs
Vnull on obligation tasks) next to what they cost, so a cut is never justified by size alone.

| Date | Model | Epoch | V0 pass (T1-T7, per task) | Vnull pass | V0-vs-Vnull gap | Cuts authorised (Rule O) | Tokens saved (derived) | Cost per correct V0 run |
|------|-------|-------|---------------------------|------------|-----------------|--------------------------|------------------------|-------------------------|
| _pending_ | claude-sonnet-5-5 | 1 | Stage A not yet run | | | | | |

How a row is filled: `node scripts/agents-md-ablation.mjs report --stage A` (counts), the verdict note (Rule O outcomes),
`fill-check` (tokens), the run rows' `total_cost_usd` (cost). Label every figure measured / derived / expected.
