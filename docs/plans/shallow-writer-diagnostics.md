# Plan: record the writer of `.git/shallow` when flake a64c1d9e0b7f hits
- **Date**: 2026-12-13
- **Status**: Complete — shipped in the PR that adds this plan (diagnostics only; debt a64c1d9e0b7f stays open)
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`)
- **Target domain(s)**: `install`, `shared-lib`

## 1. Context Summary
CI shard runs intermittently fail `sync-prior-upstream-rewritten` with `history-incomplete`: `git rev-parse --is-shallow-repository`
says `true` for the source checkout mid-run. Two Linux container runs of the shard, with git trace2 on every process, did not
reproduce it (`docs/research/shard4-sync-prior-orphan-unreproduced.md`). The next occurrence must identify the writer.

## 2. Design
- `sync-divergence.mjs`: when the probe says `true`, `shallowProbe.shallowFile` records the file at that instant (exists, size,
  mtime, age, first 5 oids, count; never a path). No decision reads it; the abort block already prints `shallowProbe`.
- `tests/helpers/shallow-diagnostics.mjs`: the failing subtest adds the commit subjects behind the oids and the running git
  processes (test output only). No retry, skip or behaviour change. Git trace2 is not switched on: it would change the CI job.

## 3. Acceptance Criteria
- [ ] A shallow repository's probe carries oids and times and no checkout path; a complete one carries nothing extra.
- [ ] The test report names the commit subject behind each oid and is empty when history was complete.
