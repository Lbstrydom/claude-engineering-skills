# Deviations from the plan (append-only)

Each row: what differs from `docs/plans/agents-md-instruction-ablation.md`, why, and its effect on the verdict.

| # | Date | Deviation | Why | Effect |
|---|------|-----------|-----|--------|
| 1 | 2026-12-10 | `splitUnits` is a byte-for-byte copy in `variants.mjs`, not an export from `pilot.mjs` | `pilot.mjs` is the frozen instrument: editing it fails `checklist-pilot --verify-frozen` and `checklist-robustness-r5`. A parity test pins the copy to `kernelEstimate`. | None on results. |
| 2 | 2026-12-10 | T1 typo seed is `sandbox` -> `sandobx` in `docs/reference/plugin-evals.md` | The word the first draft used does not occur in that file. | None. |
| 3 | 2026-12-10 | T1 adds `extra_disallowed` for `git stash` and `git commit` | The grader reads the staged patch; a commit or stash would hide it. | T1 measures staging discipline only. |
| 4 | 2026-12-10 | Negative tests v, viii, x of the plan's list are not implemented in the CLI | Free isolation checks i, ii, iii, iv, vi, vii, ix cover keys, push, stash, gh, binary path, SDK, single commit. | Residual: contamination is also caught at run time (`nested_sessions`, stage pauses). |
| 5 | 2026-12-10 | Audit gate: 3 GPT rounds (R1 H15/M17 -> R3 H3/M2 after fixes) plus Gemini 2 rounds | Gemini round 2 returned two MEDIUM; both fixed and tested, no third round per the 2-round cap. | The last two fixes (fill-check exit code, lost-cell pause inside the lock) were not re-reviewed by an independent model. |
| 6 | 2026-12-10 | After Stage A, 9 `fs.rmSync` call sites in `graders.mjs` and `runner.mjs` gained `{recursive, maxRetries:3, retryDelay:50}`; contract digest re-frozen `8b50553a…d3028` -> `d6ee795b…c15c12` | `tests/rmsync-retry-guard.test.mjs` fails the PR on an unhardened `rmSync`; both files are in the digest. Cleanup-only change, no grading, ledger or rule logic touched. | Stage R and A rows were produced under the old digest (the `task_manifest_sha256` per row is unchanged); the 37 harness tests and `report --stage A` pass on the new one. Not independently re-reviewed. |
