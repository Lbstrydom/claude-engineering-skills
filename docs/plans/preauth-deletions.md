# Plan: a pre-authorised ship never carries a deletion

- **Status**: Complete
- **Date**: 2026-12-13
- **Scope**: backend

## 1. Problem

Debt `ea5302b3abe0`: the grant reserves deletions for the user, but both `ship-commit.mjs --preauthorised` and the
coordinator's shipped-head re-check judged `git diff --name-only --no-renames`, so a deletion looked like an edit.

## 2. Design

- `gatherChanges` (`scripts/lib/ship-preauth.mjs`) returns `{status, path}` from `git diff --name-status --no-renames -z`;
  both callers use it. A rename is therefore a `D` plus an `A`.
- One `deletion` condition in the shared path rows: only `A` and `M` pass (allowlist), so `D`, `T`, `U`, unknown or empty
  refuse. A truncated stream or a failed diff is `null`, which fails every path row.
- The record parser is `parseNameStatus`, moved to `scripts/lib/vcs.mjs`; `sync-pr.mjs` re-exports it.
- The post-audit delta receives the paths only, as before.
- Tighten only: no condition is removed or relaxed, and there is no override.

## 3. Tests

Real-repository cases for a deleted file, a renamed file (with `diff.renames` on) and a plain edit plus addition;
pure cases for unknown statuses and a truncated stream.
