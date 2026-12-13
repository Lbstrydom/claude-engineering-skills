# Plan: Model-eval harness instrument defects (debt 6b2c88f77144)
- **Date**: 2026-12-13
- **Status**: Approved
- **Author**: Claude + Louis
- **Scope**: backend

Scope: backend (CLI + lib). Stack: js-ts. Source: [experiment 7](../research/experiment-7-gpt-sol-auditor-swap.md) §1.2.

## 1. Context Summary

Three claims, each checked against the code at `4419fd80`:

| Claim | Verdict | Evidence |
|---|---|---|
| (a) all arms scored identically, undetected | **real** | `computeVerdict` (`scripts/lib/model-eval/verdict.mjs`) sees one arm; `runManifestDriver` (`scripts/lib/model-eval/manifest-driver.mjs`) aggregates arms with no cross-arm comparison |
| (b) Tier C discards raw per-case outputs | **partly stale** | PR #145 (`f26da22b`) already returns `perCaseOutputs` from `scoreArmTierC` (`scripts/model-eval-auditor.mjs`), but they reach the operator only when `--out` is passed; Tier A/B promotion returns `perCaseOutputs: null`; nothing persists by default |
| (c) candidate compared with itself | **real** | `main()` in `scripts/model-eval-auditor.mjs` resolves the baseline from arm A's sentinel `latest-gpt` and never compares the two routes; the runbook only says to check `evidence.candidateRef` by hand |

Code Trace: `main()` `scripts/model-eval-auditor.mjs` → `resolveCandidateRoute` (`scripts/lib/model-eval/route-catalog.mjs`, resolves via `resolveModel`) → `runPromotionTier` → `resolveEvaluationTier` → Tier C `scoreArmTierC` ×2.

Patterns reused: `RunPreflightError` → exit 2 (`scripts/lib/model-eval/cli-shared.mjs`); `.audit/` is gitignored Category P, "per-run transcripts … Disposable" (`.gitignore`), so raw run outputs need no new ignore rule.

## 2. Proposed Architecture

New module `scripts/lib/model-eval/instrument-guards.mjs` (pure, no I/O except the one atomic write):

- `assertDistinctRoutes(candidateRoute, baselineRoute)` — throws `RunPreflightError('candidate_is_baseline', …)` naming both refs when `provider`, `resolvedModel` and `deploymentId` all match. Compares resolved routes, never normalised `source_model` (#1 single source of truth, #7 validation).
- `detectUndistinguishable(arms)` — arms `[{armId, metrics, cases}]`; with ≥2 arms having numeric metrics and identical `recall` and `falsePositiveRate` returns `{status:'UNDISTINGUISHABLE', arms, cases, identical:{recall, falsePositiveRate}}`, else `null`. Fewer than 2 measured arms is `null` (nothing compared).
- `persistRawOutputs({runId, tier, perCaseOutputs, dir})` — atomic write to `.audit/model-eval/<runId>.raw.json`, returns the path; `null` outputs still write an explicit `{tier, perCaseOutputs: null}` stub so absence is visible.

Wiring: `main()` calls `assertDistinctRoutes` in the promotion branch before `createEvalRun`; `runPromotionTier` Tier A/B collects `{kdId, candidateFindings, baselineFindings, gradings}`; `main()` persists after every run (both tiers, incl. budget-stopped) and adds `rawOutputsPath` to the `--out` JSON and summary; promotion summary says `UNDISTINGUISHABLE` when candidate and baseline metrics tie; `runManifestDriver` adds `comparison` to its output and summary line.

Right-sizing: band-aid = doc note (status quo); over-built = a store table for raw outputs plus a comparison service. Chosen: one pure module, a gitignored file, one output field; the store's verdict schema is untouched.

Inherent part of (c): the alias legitimately means "current production", so the comparison cannot be made meaningful; the harness refuses it rather than fixing it.

## 7. File-Level Plan

- `scripts/lib/model-eval/instrument-guards.mjs` (create) — the three helpers above.
- `scripts/model-eval-auditor.mjs` (modify) — refusal, persistence, A/B per-case capture, summary line.
- `scripts/lib/model-eval/manifest-driver.mjs` (modify) — `comparison` field.
- `docs/runbooks/model-eval-harness.md` (modify) — raw output location, refusal, UNDISTINGUISHABLE.
- `docs/research/experiment-7-gpt-sol-auditor-swap.md` (modify) — pointer to the fix.
- `tests/model-eval-instrument-guards.test.mjs` (create) — red-first tests with negative controls.

## 8. Risk & Trade-off Register

- A model-output file under `.audit/` could hold text derived from the corpus diff; it never leaves the machine and the diff already passed the egress gate.
- Store verdict stays as is; `UNDISTINGUISHABLE` is a reporting layer, so an old reader still sees the stored verdict.
- Deferred: a cross-run comparison (separate screen runs of different models, as experiment 7 did) — needs the manifest path, which this covers.

## 9. Testing Strategy

Proof plan: red tests first, each with a negative control, fake producers only (no provider call, no spend).

- `assertDistinctRoutes`: same route throws `candidate_is_baseline` (positive); different model passes; same model, different `deploymentId` passes.
- `detectUndistinguishable`: three arms 0/1.0 flagged with counts; one differing arm not flagged; a single arm and null metrics not flagged.
- `persistRawOutputs`: Tier C shape and Tier A/B shape written under a temp dir; path returns; null outputs write an explicit stub; no write outside `dir`.
- `scoreArmTierC` with `_extractStructured` fake keeps `perCase` (regression for #145).
- `computeUndistinguishable` wiring through `runManifestDriver` internals.
