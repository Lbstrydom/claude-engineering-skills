# Stage R rehearsal (V0 only, claude-sonnet-5-5, epoch 1)

Command: `node scripts/agents-md-ablation.mjs run --stage R ...` (2026-12-10). Rows: `runs/R/runs.jsonl`.

- **measured:** 8/8 cells settled, 8/8 graders passed, 0 contaminated, 0 lost. Campaign spend $1.50 (about $0.19 per cell, 1-14 turns).
- **measured:** `fill-check` (`/context all`, V0): AGENTS.md loaded at 23.9k tokens, cost $0.
- **derived:** Stage A = 75 runs at about $0.19 = about $14, far under the $55 cap.
- **Risk to read in Stage A, not here:** V0 passes everything, so tasks may be too easy to separate V0 from Vnull (ceiling). Stage A's `instrumentSighted` check (Vnull trails by at least 4 on T5/T6) is the test; if it fails, nothing is concluded.
- Cold/warm cache case not separately measured; per-cell cost was uniform, so no cache anomaly seen.
