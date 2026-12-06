# Plan: `lease status` answers "may I start heavy now?" in one line, and the gate and lease share one host reading
- **Date**: 2026-12-06
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM library + CLI; docs)
- **Target domain(s)**: `fleet`
- **Depends on**: docs/plans/fleet-lease-host-load-aware.md

Source: upstream report 60e2ca53 (storyline, 2026-12-05). Measured twice: `heavy slot: FREE` beside a live CI marker that HOLDS BACK
fresh heavy runs, and beside `host load: BUSY` at 96% CPU. And `fleet-host-gate.mjs check` (3000 ms window) vs `lease status`
(1000 ms window) gave opposite verdicts within the same minute (21:33Z, 22:18Z).

## Design (smallest true function of the problem)
1. `heavyStartVerdict` (`scripts/lib/fleet/lease-verdict.mjs`, pure): CONJUNCTIVE over slot, honoured CI markers and host load.
   Output `may start heavy now: yes|no - <reasons>`; also in `lease status --json` as `verdict`. An unmeasured signal fails
   open (the #600 policy kept) and the line says so, with the policy, never a bare "yes". The `heavy slot: FREE` line is annotated
   "the lease only - not the go/no-go".
2. `measureAndAssess` (`scripts/lib/host-load.mjs`): the ONE window (`hostLimits().sampleMs`) and the ONE threshold. Called by the
   gate `check`, the lease host gate (`hostGateFromEnv`) and `lease status`, which now takes its `machine CPU` figure from that
   same reading (its own 1000 ms sampler only when the gate is off or CPU was not measured). Both print the window.
   Hysteresis: none, deliberately. The rule is stateless, so one reading gives one verdict for every caller; a band needs the
   previous verdict, which two callers do not share.

## Rejected
- Having the lease read a published snapshot of the gate: a second moving part and a staleness window for a problem a shared function removes.
- Band hysteresis with a state file: new persisted state to avoid a flap the single window already damps.

## Acceptance
- `tests/fleet-heavy-verdict.test.mjs`: red on the old code (3 failures), green after: verdict cases from both reports, `--json`
  verdict, the gate `check` and the lease host gate get the same window and verdict for a load that swings, `lease status` states the gate's window.
