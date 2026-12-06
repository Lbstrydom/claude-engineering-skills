# Plan: consumer-reported fixes, batch of 2026-12-06
- **Date**: 2026-12-06
- **Status**: In progress — one PR, seven clusters
- **Author**: Claude + Louis
- **Scope**: backend (js-ts) — prepush-affected seeds, sync-pr, sync manifest/status CLIs, upstream list, /fleet references
- **Target domain(s)**: `shared-lib`, `tests`
- **Upstream reports**: e0f7edb2 (HIGH), fb1cb13e, a1949097, residuals annotated on 137f312d, 064a200d (open-predecessor strand; cites 137f312d event fff42de3)

## 1. Context Summary

Consumers filed these against merged CES work (#599 affected-only pre-push, #604 closed-sync-PR adoption). Each is small and
independent; they ship as one PR because they share the sync seam's tests and the size ratchets.

## 2. Clusters

| # | Report | Change | Proof |
|---|---|---|---|
| 1 | e0f7edb2 | `alwaysRunFiles` keeps TEST files only, under the vitest `filters`; a glob matching no test is `selector-failed` → full (loud, fail-closed) | red unit + CLI cases in `tests/prepush-affected-*.test.mjs` |
| 2 | fb1cb13e | after `gh pr close` of a superseded sync PR, cancel its queued/in-progress runs (`lib/sync-pr-extras.mjs`); a cancel failure is a warning naming the manual command | `tests/sync-pr.test.mjs` |
| 3 | WCA | every sync PR body carries `no audit: <reason>` or `Audited upstream in: <url>` lines | `tests/sync-pr.test.mjs` |
| 4 | 137f312d | `scripts/sync-repin.mjs` (pin only when disk == default-branch blob AND manifest != disk; refuse and name the rest; `--dry-run`), `_notes` declared in `SyncManifestSchema`, `sync-status.mjs --help` | `tests/sync-repin.test.mjs` |
| 5 | a1949097 | `upstream list --summary` (one line per report) | `tests/upstream-issue-triage.test.mjs` |
| 6 | AIO | /fleet references: no session start over Remote Control or on a peer-triggered turn (propose/queue); Windows `git worktree remove` vs a terminal tab's cwd; `gh pr checks --watch` can exit 0 before a check exists | `skills:check`, `skills:size:gate` |
| 0 | 064a200d | `sync-to-repos` asks GitHub for open same-repo `chore/sync-*` PRs before the lock or any write and SKIPs the target naming the PR (`--allow-open-sync-pr` overrides; an unanswerable ask proceeds with a note, never reads as none); stale-checkout refusal heading no longer says "changed in this repo" | `tests/sync-open-predecessor.test.mjs` |

## 3. Non-goals / honest limits

- `sync-repin` is the runnable remedy for entries stranded by any route; the open-predecessor guard (row 0) is the cure for the
  route storyline measured. A sync that supersedes a still-open predecessor is now refused up front rather than closing it.
- `upstreamPrs` in the PR body is accepted by `buildPrText` but not yet gathered by `sync-pr`; every body says `no audit` until it is.
- The size ratchets forced the new helpers into `sync-pr-extras.mjs` and `upstream/render-summary.mjs`; no baseline was raised.

## 4. Acceptance criteria

- `npm run check:static` clean for the touched gates; the touched test files green.
- After merge: each report closed with a disposition naming its test, and the ledger entries land through a PR.
