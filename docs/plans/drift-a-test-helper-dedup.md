# Plan: Drift section A — duplicated test helpers

- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend
- **Target domain(s)**: `tests`

## Context Summary

Drift score at main `02509088` is 89 against a threshold of 20. The score is the number of duplicate symbol
pairs (same signature hash, a cluster of n counting n(n-1)/2). Section A owns every cluster involving a test
file: **57 pairs** (measured by running `scripts/symbol-index/extract.mjs` `extractSymbols` over the cluster
files and grouping by `signatureHash` + kind), plus one unlisted test-only pair (`vec`). Sibling sessions own
the production clusters. Follows `docs/plans/test-helper-consolidation.md`.

## 1. Proposed Architecture

One definition per helper, placed by who can reuse it (#1 DRY, #10 single source of truth):

| Copy | Resolution |
|---|---|
| `sleep` (5 copies) | Node's own `setTimeout` from `node:timers/promises` in the four test files. No new helper; stdlib import keeps the hang fixtures standalone. The production copy in `llm-budget.mjs` then has no twin |
| generic value/fs helpers: `rmrf`, `tmpDir`, `rmDir`, `ago` | delete; use `rmrf`, `mkdtemp`, `rmRetry`, `isoAgoFrom` already in `tests/helpers/fixtures.mjs` |
| generic with no existing home: `killQuietly`, `writeChecklist`, two `sha` digests, `norm`, `quiet`, `ledgerOf`, `readJson` | exported consts in the consolidated section of `fixtures.mjs`, so the dup ratchet governs them |
| fleet: `fleetDirOf`, `FUTURE`, `ran` | `tests/helpers/fleet-repo.mjs` |
| fleet lease: `q`, `run`, `valid`, `acq`, `journalKinds` | `tests/helpers/fleet-lease-world.mjs`; per-file differences (`repoOf`, `forMin`, clock, probe) become factory arguments |
| sync e2e: `sync` (two shapes), `sourceBlob`, `lastSync` | `tests/helpers/consumer-fixture.mjs`, factories taking the per-file root |
| solo-control `refusingPolicy`, `cli` | new `tests/helpers/solo-control.mjs` |
| dashboard home `readerOf`, `okRun`, `HOME_OPTS` | new `tests/helpers/dashboard-home.mjs` |
| debt migrate `makeEntry`, `commitAll` | new `tests/helpers/debt-migrate.mjs` |
| ship `failing`, `reasonOf` | new `tests/helpers/ship-preauth.mjs` |
| model eval `noEgress`, `fakeZodTextFormat` | new `tests/helpers/model-eval-decision.mjs` |
| budget `cli` | `tests/helpers/budget-crossing-repo.mjs` |
| `rec` | new `tests/helpers/coverage.mjs` |
| `vec` | `tests/helpers/db-fixtures.mjs` |
| `un` (test twin of a private production const) | delete the test const; write the `{ measured: false, why }` literals where used. The production const is not exported and `scripts/**` is out of scope |
| `hex` in `tests/fixtures/fleet-lease-v1-schema.mjs` | `@duplicate-justification`: a frozen v1 schema fixture must not follow production changes |

**Behaviour contract**: a cluster is one signature hash, so its copies have the same name and the same body
after whitespace and comment folding. The only way a move can change behaviour is a free name resolving to
something else, so every binding a body closes over (`repoOf`, `consumer`, `git`, `REPO_ROOT`, `NOW`, a clock,
a probe) is either passed in by the caller or checked to be the same in both files before it moves with the
helper. Same-named helpers with different bodies (the two `sha` digests, the two `sync` shapes, the two `q`
shapes) stay separate functions.

**Ratchet**: governs the exported consts in the consolidated section of `fixtures.mjs` (same syntax tree,
any local name, top-level `const` in any file under `tests/`). It gains one more governed shape, the
promise-`sleep` `(ms) => new Promise((r) => setTimeout(r, ms))`, whose answer is the stdlib import. Limits:
a different parameter name, a `function` declaration or a non-top-level copy is not seen by the ratchet;
domain helpers in other `tests/helpers/*.mjs` files are not governed. `arch:drift` still counts all of
those. The baseline stays empty.

The plain hex `sha` digest is not in `fixtures.mjs`: the whole-repo measurement showed that copy twinning a
production helper, so the three tests import `sha256Hex` from `scripts/lib/audit/step-back-replay.mjs`.

## 2. File-Level Plan

Every test file named in the clusters (modify: delete the local copy, import), the helper modules above
(modify or create), `tests/test-helper-dup-ratchet.test.mjs` (modify), this plan and the generated
`docs/plans/README.md`. Nothing under `scripts/**`.

## 3. Risk & Trade-off Register

- **A helper that closes over a per-file binding** (`repoOf`, `consumer`, `git`, `REPO_ROOT`) silently changes
  behaviour if moved as-is. Mitigation: it takes that binding as an argument; thunks for `let`s assigned in hooks.
- **A moved path-relative constant** resolves from `tests/helpers/`, one level deeper than `tests/`.
- **Importing a helper that imports production modules** into a black-box sync test: `consumer-fixture.mjs`
  and `fixtures.mjs` are already imported there.
- Not done: no threshold change, no path exemption.

## 4. Testing Strategy

Behaviour-preserving refactor: the existing tests are the oracle. Run every touched test file, then the full
suite under the fleet lease. New ratchet check: a synthetic renamed `sleep` is detected (positive control)
and a `sleep` with different behaviour is not (negative control).

Removal is measured over the **whole repository** with the same grouping (`extractSymbols` over every tracked
and untracked-unignored source file, clusters by `signatureHash` + kind, raw, before justification pragmas),
keeping the clusters with at least one `tests/` member. Before, at `02509088`: the 57 section A pairs, the
`vec` pair, and the pairs between `scripts/lib` and its frozen copies under `tests/fixtures/anchor-contract/`
(a frozen fixture tree, not part of the drift score at main, untouched here).

## 5. Acceptance Criteria

- [ ] The §4 measurement, ignoring the `anchor-contract` fixture tree, reports exactly one test-involving
  cluster: `hex` in `scripts/lib/fleet/lease-model.mjs` + `tests/fixtures/fleet-lease-v1-schema.mjs`.
- [ ] `npm test` passes; the dup-ratchet baseline is unchanged (empty).
- [ ] `git diff --name-only origin/main...HEAD` shows nothing under `scripts/`, and `git status --porcelain` is empty.
