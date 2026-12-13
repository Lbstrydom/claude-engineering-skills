# Plan: tests must not queue on the machine's real fleet lease

- **Date**: 2026-12-13
- **Status**: Complete

## Problem

`tests/test-tier-gate.test.mjs` runs the real `scripts/prepush-check.mjs` in fixture repos with a child env from
`hermeticGitEnv()`, which leaves `FLEET_MACHINE_DIR` unset. Each case queued on the shared `~/.claude-fleet` lease as
`prepush:case-N@repo` (journal, 2026-12-13 09:35-10:00Z), holding up every repo on the machine.

## Change

- `tests/helpers/test-machine-dir.mjs` owns the one throwaway lease directory (moved out of `fleet-repo.mjs`, which
  re-exports it).
- `hermeticGitEnv()` sets `FLEET_MACHINE_DIR` to it and blanks an inherited `FLEET_LEASE_RUN_TOKEN`, so every suite that
  builds a fixture child env through it or `scrubbedEnv()` is isolated. A caller's `extra` still wins.
- The tier-gate suite gives each run a throwaway `HOME` and fails if a `.claude-fleet` appears in it, with a positive
  control that the lease was taken and written to the test directory. It also pins an idle host.

## Acceptance

- The tier-gate check fails when the helper does not isolate the lease, and passes when it does.
- No file under `scripts/lib/fleet/` changes.

## Out of scope

A suite that builds a child env from raw `process.env` is not forced through the helpers.
