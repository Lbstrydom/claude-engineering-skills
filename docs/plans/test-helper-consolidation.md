# Plan: Test-Helper Consolidation + Duplication Ratchet

- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend

- **Target domain(s)**: `tests`

## Context Summary

`npm run arch:drift` on main 4419fd80 scored RED 211/20 (11680 symbols, 0 layering violations).
`node scripts/symbol-index/duplicates.mjs --json --limit 500` (measured 2026-12-13) lists 92 clusters; 68 are
`tests/`-only (167 of 211 pairs) — per-file copies of one-line helpers (`stripAnsi` x6, `ok` x5, `rm` x8, `iso` x7,
`git` x11, `oid`/`OID` x7, `stats` x6, `mk`/`mkTmp` x7, `E` x4, `at` x6, `freePort` x3, `link` x3, `read` x9, `alive` x5).
The other 24 clusters touch `scripts/`/`docs/` and are out of scope.

Code Trace: `tests/helpers/fixtures.mjs` (already home to `SHA`, `useTempDirs`, `makeGitRunner`, …, #644).

## Proposed Architecture

- Add a "consolidated" section to `tests/helpers/fixtures.mjs` (#1 DRY, #4 single source of truth). Copies are replaced only
  when their whitespace-normalised body is byte-identical; a genuine behavioural variant keeps its own name
  (`pidAlive` vs `pidAliveOrDenied` — EPERM; `readLf` vs `readerOf`; `isoOfMs` vs `isoAgoFrom(NOW)`).
- Closure-bound copies become factories with one call per file (`const mk = trackedMkdtemp(TMP)`,
  `readerOf(() => consumer)`, `probeFor(SCOPE)`); the call form is not a duplicate function body.
- Replacement was mechanical (a ~25-rule script matching normalised declaration text), because ~70 regular edits.
- Ratchet (#11 testability): `tests/test-helper-dup-ratchet.test.mjs` + `scripts/lib/test-helper-dups.mjs` +
  `.test-helper-dup-baseline.json`. A copy = any top-level `const` under `tests/` whose initialiser has the same syntax tree
  (`@babel/parser`) as a consolidated helper's, under any local name. A closure-bound copy of a factory's product is not caught. Drift-only: an un-baselined copy fails, a stale baseline entry fails. Baseline is empty.
  It runs in `npm test`, so it needs no new CLI/flag/smoke/gate-contract surface.
- Right-sizing: band-aid = raise the drift threshold / add exclusion pragmas (forbidden); over-built = a new CLI gate with
  `--update-baseline`, smoke registration and a gate contract. Chosen: one test + one lib; the current requirement is "a new copy fails the push".

## Sustainability Notes

New helper copies are caught under any local name. Adding a helper = add an export after the marker in `fixtures.mjs`
(an initialiser of 20+ chars is auto-covered).

## File-Level Plan

- `tests/helpers/fixtures.mjs` (modify) — consolidated helpers.
- `tests/*.test.mjs` (modify, ~72) — drop local copies, import from fixtures.
- `scripts/lib/test-helper-dups.mjs` (create) — scanner.
- `tests/test-helper-dup-ratchet.test.mjs` (create) — gate with positive and negative controls.
- `.test-helper-dup-baseline.json` (create) — tolerated copies (empty).
- `docs/reference/ratchet-gates.md` (modify) — document the ratchet.

## Risk & Trade-off Register

- A file another session is mid-edit on could conflict; changes are one-line removals + one import line.
- `rmsync-retry-guard` requires the exact option set; `rmRetry` carries it verbatim.
- Pre-existing hanging suites are not touched.

## Testing Strategy

- Run every touched test file (affected tests, not only the helper tests).
- Proof plan: ratchet scan of HEAD sources finds 58 copies (red); of the working tree finds 0 (green); synthetic renamed copy detected; variant not flagged.
- Drift: `arch:refresh` then `arch:drift`, before 211, after reported in the PR.
