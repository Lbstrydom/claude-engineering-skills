# Plan: shard the CES full suite across parallel Actions jobs
- **Date**: 2026-12-04
- **Status**: In progress
- **Author**: Claude + Louis
- **Scope**: backend (one workflow, one runner flag, one pure planner, one guard test; no UI) · stack `js-ts`
- **Target domain(s)**: `scripts`, `shared-lib`
- **Depends on**: docs/plans/ci-full-suite-actions.md (the single `full-suite` job this splits).

Origin: Louis's decision of 2026-12-04, "both - raise to 45 and split the suite". The single job ran 19 to 30 minutes against a 30 minute cap (main 19 min, run 47387343232; two PRs cancelled at the limit). The cap was raised to 45 first (#585); this splits the work so no single job nears either figure. Budget constraints B1-B3 of the parent plan hold: standard runners, no artifacts, no cache, cancelling concurrency.

## 1. Design

| # | Decision | Why |
|---|---|---|
| D1 | `scripts/lib/test-shards.mjs` plans the shards: a pure function of the test files that exist and the recorded `measuredMs` of the heavy list (`.test-tiers.json`); other files weigh `DEFAULT_WEIGHT_MS`. Greedy longest-first onto the lightest shard. | Deterministic from committed content; no list of files to maintain, so a new test file is placed automatically. Recorded timings exist only for the 55 heavy files, so the rest are weighted flat. |
| D2 | `run-tests.mjs --shard i/n` runs slice i of the default set. The existing selection check (`finishRun`, the one used by the preflight and the branch tier) compares the files that RAN with the slice, both directions, and fails closed when the timing report cannot confirm it. | A shard that ran the wrong files, or whose evidence is unreadable, must not read green. `adjudicateRun` (the guard report and hang guard) is unchanged. |
| D3 | `full-suite.yml`: a `shard` matrix job (4 shards, `fail-fast: false`) plus an aggregate job named `full-suite` with `needs: shard` and `if: always()`. | The ruleset pins the check name `full-suite`; `ci-verdict` grades the workflow RUN conclusion (not a job name), which is success only when every job is. `always()` makes a failed or cancelled shard turn the aggregate red instead of skipped. |
| D4 | The aggregate runs `test-tier.mjs verify-shards --count 4`: every default test file in exactly one shard, both directions. `tests/full-suite-shards.test.mjs` pins the matrix length to `SHARD_COUNT` and seeds a gap and a duplicate to prove the check fires. | "In no shard or in two" is the failure sharding adds; the plan is derived per checkout, so this proves the derivation, and the unit test proves the check can fail. |
| D4b | `planForCheckout` THROWS when `.test-tiers.json` is unreadable or malformed (no flat-weight fallback), and every shard and the aggregate print the plan's fingerprint. | Each shard plans on its own runner; a runner that degraded silently would partition differently from its siblings and still validate its own slice (audit R1 H1/H2/H4). Determinism from one commit is the invariant, so degradation must fail the runner. |
| D5 | Gate provenance (observe) runs on shard 1 only; every shard installs dependencies and Chromium. | One observation per run; the per-shard setup is about 2 minutes and costs nothing on a public repo. |

## 2. Not done, on purpose

- No local sharding of `npm test`: the local pre-push tiers are unchanged.
- No per-file timing store: `TEST_TIMING_KEEP` output per shard is printed to each job summary, and `refresh-heavy` still reads it. Rebalance by refreshing `.test-tiers.json`.
- The DB suites stay as they are: without a DSN they skip inside whichever shard holds them, and `postgres-parity.yml` runs them.

## 3. Measurements

Shard job timeout is 30 minutes (the single job's cap was raised to 45 in #585): each shard carries about a quarter of the work, and the point of sharding is that no job nears either figure. Raise it if a measured shard approaches 20 minutes.

See the PR description (shard times from the PR's own run, labelled with the run id).
