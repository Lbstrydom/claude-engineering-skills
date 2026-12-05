# Audit summary: affected-only pre-push tests

- **Plan**: [prepush-affected-tests.md](prepush-affected-tests.md)
- **Date**: 2026-12-05

## Plan audit (`/audit-plan`, SID `audit-plan-1796478891270-280620`)

GPT R1 H4 M2 → R2 H2 → R3 H1 M2: 11 findings, all accepted and fixed. Gemini plan gate R1 CONCERNS (G1 HIGH: `.md`
is `declarative` in `matchFileKind`, so docs-only never reached the none row; verified by running it), R2 APPROVE.

## Code audit (`/audit-code`, SID `audit-code-1796481386432-301932`)

| Round | Verdict | H | M | Accepted / fixed | Dismissed |
|---|---|---|---|---|---|
| R1 (diff, all passes) | SIGNIFICANT_ISSUES | 6 | 9 | 12 (3 as compromise) | M6 real-runner (verified by hand), M7 skipped-only file, M9 adjacency marker |
| R2 (backend, sustainability) | SIGNIFICANT_ISSUES | 5 | 6 | 9 | H3 (= R1 M7, same concern), H4 (already fixed) |
| R3 | SIGNIFICANT_ISSUES | 1 | 6 | 5 (1 as compromise) | M1/M2 bounded mention-scan I/O (accepted risk) |
| R4 | PASS | 0 | 1 | 1 (mechanical) | - |
| R5 (after the final gate: fleet `runChild` reuse) | SIGNIFICANT_ISSUES | 1 | 3 | 4 | - |
| R6 (round cap) | SIGNIFICANT_ISSUES | 1 | 1 | 2 (fixed at the cause: `runChild` gained a `cwd`) | - |

After R4 the own tree-kill runner was replaced by fleet's `runChild` (`lib/fleet/lease-spawn.mjs`, already used by
`prepush-step.mjs`), which R5/R6 audited; R6 is the code-audit cap, so its fix went to the Gemini round-2 gate.

Between R1 and R2 the change also took wine's design input (WCA session, wine `a36462178`): `alwaysRun`,
`mentionScan`, argv batching and an opt-in `budgetSeconds` (plan §Addendum).

**Final gate**: Gemini (`gemini-4-neon`) round 1 **APPROVE**, `gateDisposition: approve`, 0 blocking, 1 LOW (a stale
sentence in the reference doc, fixed after the gate). **Round 2** (over the R5/R6 changes): **APPROVE**, 0 blocking, 0
debt. Coverage note from both rounds: `Code: PARTIAL` (801 changed lines never shown in round 2), so the approval covers
the lines the reviewer was shown.

**Census** (R4): backend and sustainability `completed`; structure, wiring, frontend, duplication and adjacency
`ineligible (excluded by --passes on R2+; R1 ran all of them)`; R1 adjacency `errored (enumeration bound,
maxContainers=54)`; arch-memory `ineligible (--scope diff)`.

## Proof

- Positive controls: affected mode runs exactly the affected file; every selector failure runs the full suite
  (`tests/prepush-affected-cli.test.mjs`).
- Negative controls, each run red and then restored: v19 export removed (5/5 red); a selector failure returning an empty
  affected selection (4/4 red); `none` excluded from the post-lint recheck (red); the post-run tracked check disabled
  (red); a status-only fingerprint (red). The budget tree-kill control cannot discriminate on Windows: libuv puts
  Node-spawned children in a kill-on-close job, so a parent-only kill also reaps them. The test carries a
  started-marker vacuous-pass guard, and the process-group kill is exercised on the Linux CI run.
- Real runner (vitest 5.0.3, Windows, a throwaway wine worktree, commit `644c0c457` replayed): `--dry-run` selected 61 of
  2,369 unit files, identical to a hand `vitest list --changed`; the affected run passed 61 files / 828 tests,
  `verdict=pass target=head`, 63 s at `--maxWorkers=2`. This predates the seeds/budget additions, which the fake-runner
  suite covers.
- Suites: `tests/prepush-affected-decide.test.mjs` + `tests/prepush-affected-cli.test.mjs` + fleet lease-spawn tests 167/167;
  hook v16/v18/v19 green. `tests/run-tests-hang-controls.test.mjs` failed 9/13 when run beside four other suites on the
  shared box (172 node processes) and passed alone; it imports only `stopTree`, which this change does not touch.
