# Audit summary — consumer hydrate bootstrap hardening

Plan: [consumer-hydrate-bootstrap-hardening.md](consumer-hydrate-bootstrap-hardening.md). Base `c622c845`.

## /audit-plan

GPT 3 rounds (R1 7H, R2 1H 3M, R3 1H 1M; 13 of 14 accepted, file modes dismissed). Gemini final gate
round 1: APPROVE, 0 blocking, 0 debt.

## /audit-code (GPT, `openai-audit.mjs`)

| Round | Scope | Verdict | Findings | Disposition |
|---|---|---|---|---|
| R1 | whole diff vs c622c845, all passes | SIGNIFICANT_ISSUES | H16 M11 | 24 fixed; H3/H13 compromise after rebuttal (sync lock + stamp rewrite already detect an overlapping sync; test added); M3 dismissed (hand edits outside the trust model) |
| R2 | R1 fix diff | NEEDS_REVISION-level | H2 M3 | all fixed (common-dir identity, ls-tree absent vs unknown, ancestor lookup) |
| R3 | R2 fix diff | H1 M1 | symlinked `.git` followed | fixed |
| R4 | R3 fix diff | PASS | H0 M0 L0 | — |
| R5 | whole branch code diff, 4 passes | SIGNIFICANT_ISSUES | H3 M5 | 6 fixed; file modes dismissed (the sync writes no modes) |
| R6 | R5 fix diff | PASS | H0 M2 L0 | both fixed |

Round cap (6) reached. Threshold (`H==0 && M<=2 && quickFix==0`) met at R6; the strict "2 stable
rounds" rule was not met, because R5's whole-branch view raised new findings after R4's PASS. The R6
fixes and the final-gate fix that followed were reviewed by the Gemini gate below, not by a further GPT
round (a 7th exits CAPPED).

Detector census (`lib/audit/detector.mjs`): not blocked, 0 detectors recorded.

## Final gate (Gemini, `gemini-4-argon`, `--batch`)

- Round 1 (after R6): CONCERNS → `approve_with_debt`, 0 blocking, 1 debt (G1: the planner read a
  malformed stamp as present). Code coverage FULL in all 4 batches.
- G1 fixed (`stampNamesCommit`, one reading for skills-hydrate and the doctor) with tests.
- Round 2: **APPROVE**, gate `approve`, 0 blocking, 0 debt, Code coverage FULL in all 4 batches.

## Local verification

- `node --test` over the touched suites: green (hydrate-bootstrap, skills-hydrate, doctor-probes,
  fleet-bundle-stamp-hydrate, sync-playwright-alignment, worktree-preflight-gate,
  prepush-worktree-anchor, audit-readiness, rmsync-retry-guard, cli-entry-guards).
- Full `npm run check` (fleet lease): static gates green; the suite had 20 failures + 3 cancelled in
  four files (own-model-coverage-relocated, prepush-installed-tree-identity, sync-block-holds-e2e,
  test-tier-gate) that reproduce identically on `main` c622c845 in a clean worktree on this machine
  (missing `dotenv`/`zod` in temp consumers, an undeclared `lru-cache`): machine `node_modules` drift,
  not this change. CI's full-suite run is the authoritative one.
- Negative controls: the retired one-liner exits 0 without a stamp and deletes a file in another tree
  through a junctioned `scripts/`; the hard-link and `..cache` guards go red when their fix is reverted.
