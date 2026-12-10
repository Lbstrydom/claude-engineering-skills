# Re-running the AGENTS.md ablation on a new model

When to run: a new model ships (Model Swap-In rule: synchronous, adjudicate in the same sitting, verdict in `docs/research/`).
Never as a standing collector. The question it answers: do the instructions still change behaviour, and which cuts are now free?

1. Pin a fixture at the commit under test: `npm run fixture:create -- --name agents-md-ablation --rev $sha --install`.
2. Bump `ABLATION_CONTRACT_EPOCH` in `scripts/lib/agents-md-ablation/runner.mjs`. A new model, seed or input is a new epoch, never a resume (the campaign config refuses a mismatch).
3. `variants --write`, then `negative-tests` (free), then `fill-check --stage R`.
4. Stage R rehearsal, then `freeze`, then Stage A (V0 vs Vnull). Louis approves the spend and the cap each time; the cap is a validated argument, never a default you raise.
5. Read the instrument first: V0 must pass at least 8 of 10 on T5/T6 and Vnull must trail by at least 4, or the instrument is not sighted on this model and nothing is concluded.
6. Only then Stage B (cut candidates), under a fresh approval.
7. Append one row to `docs/research/agents-md-ablation-2026-12/history.md` (copy the directory for a new campaign) before closing.

Purpose over cost: a cut is authorised only by Rule O per obligation (ties authorise, one extra failure blocks). Cost and tokens are reported beside the verdict and never decide it.
