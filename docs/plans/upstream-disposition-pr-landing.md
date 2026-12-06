# Plan: `upstream fix|wont-fix` lands its ledger entry through a PR, never in a working copy

- **Date**: 2026-12-06
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (CLI; no UI)

> **Target domain(s)**: `cross-skill-bridge`, `shared-lib`, `tests`.
> Supersedes the notice-only remedy of [upstream-disposition-landing.md](upstream-disposition-landing.md) §2.3.

---

## 1. Context

`node scripts/cross-skill.mjs upstream fix|wont-fix` wrote the closure entry into
`scripts/upstream-dispositions.json` of whatever checkout it ran in, then printed
"origin/main does not carry this entry yet". Nothing landed it. Measured 2026-12-05: the
shared main checkout held 9 such entries accumulated over weeks, 8 never committed; the store
said "closed" while the committed ledger had no entry, and the bytes sat mixed into the user's
own uncommitted changes. They were backfilled by hand in #605 and #606.

The previous fix (upstream-disposition-landing.md) made the gate attribute the divergence to
the pushed range and made the CLI print landing instructions. It left the landing to a human
reading stderr, which is the thing that failed.

## 2. Design

### 2.1 Band-aid, over-build, this

- **Band-aid**: print a louder notice. Rejected; the notice already existed.
- **Over-build**: a long-lived "dispositions" PR the CLI appends to, or a bot that lands the
  file. Needs state (which PR is open, is it stale) and a second actor.
- **This**: `landDispositionEntry` ([disposition-landing.mjs](../../scripts/lib/upstream/disposition-landing.mjs)).
  Fetch origin/main; if it already carries the entry, stop. Otherwise cut a **throwaway
  worktree** from `refs/remotes/origin/main`, apply the entry with the existing single writer
  (`upsertDispositionLedgerEntry`, aimed at the throwaway tree), commit that one file, push a
  branch, `gh pr create`, print the URL, remove the worktree and the local branch.

### 2.2 Invariants

1. **The invoking checkout is never read for its ledger and never written.** Only git
   plumbing (`fetch`, `worktree add/remove`, `branch -D`) runs against it.
2. **Landing runs BEFORE the store transition.** A landing failure throws `LANDING_FAILED`
   with the store untouched. Success is never reported while the entry exists only locally.
3. **The PR opens as a DRAFT** (cannot merge before the store agrees). After the store write:
   success -> `gh pr ready` (failure throws `LANDING_FAILED`, naming the draft); failure ->
   `gh pr close --delete-branch` (best effort, reported as `close-failed` when it cannot).
   **Never merged, never `--auto`.** The PR is for a human or the coordinator to squash-merge.
4. If the store write fails after the PR opened, the notice names the PR and says do NOT
   merge it (the gate would read ledger-ahead-of-store).
5. A stale base is refused: a failed fetch is `LANDING_FAILED`, never a landing from an old ref.

Branch names are `chore/upstream-disposition-<id8>-<ms timestamp>-<pid>`; only the branch this call
created is ever deleted (locally by `branch -D`, remotely by `gh pr close --delete-branch`).
The PR repository is whatever `origin` and `gh` resolve for the checkout; base is `main`.

A THROWN store write is ambiguous (the commit may have landed with its response lost), so the draft is
neither readied nor closed: the notice says to check `upstream history` and then `gh pr ready` or
`gh pr close`. A returned `{ok:false}` is definitive and closes the PR. A checkout whose `origin` has no
ledger (a consumer repo) is refused, so a PR can never create a ledger in the wrong repository. Only a
branch this call created is deleted.

**Accepted limits** (independent: none changes what the gate reports). A process killed between the store write and `gh pr ready`
leaves a closed row with a draft PR and no notice; the reconcile gate reports it on every push. A retry first looks for an open PR with the same title and REUSES it (no duplicate after a lost
`gh pr create` response); a failed listing falls through to opening a new one, whose duplicate merges as a no-op. Concurrent closes of the SAME issue are settled by the store
(terminal states are final), and the loser's PR is closed by the failure path. A PR abandoned open
keeps the reconcile gate reporting "never committed here" on every push, which is the durable
reminder; no extra monitor is added.

### 2.3 Not changed

- `upstream:coverage:gate` and `upstream:reconcile:gate` semantics. The reconcile gate
  already reports every store-closed row whose entry is absent on the pushed commit, as
  "not caused by this push" with "never committed here" when origin/main lacks it too. That is
  the requested check, so no new gate is added.
- `upstream reconcile --apply` (the repair path). It still writes the working tree by design
  (an operator-run, precondition-hashed repair); folding it onto this module is a follow-up.

### 2.4 Concurrency

Two closers open two PRs touching the same JSON file. Entries are sorted by `issueId`, one
object per entry, so unrelated entries merge textually in the common case; a conflict is a
normal PR rebase.

## 3. Tests

[upstream-disposition-pr-landing.test.mjs](../../tests/upstream-disposition-pr-landing.test.mjs):
real git, bare origin, a dirty clone (including an uncommitted edit to the ledger). Asserts the
clone is byte-identical afterwards, the branch differs from main by exactly the ledger file, no
branch or worktree is left, no `merge` or `--auto` is ever requested, and each failure
(`gh`, push, fetch) throws `LANDING_FAILED`. **Negative control**: the legacy write-into-checkout
path fails the same invariant.

## 4. Acceptance criteria

- [ ] From a dirty checkout, `upstream fix` leaves the working tree byte-identical and prints a PR URL.
- [ ] A failed `gh`/push/fetch exits non-zero with the store row unchanged.
- [ ] No `gh pr merge` call exists in the module.
