# Plan: Name why a ship-batch member is BEHIND (`behind-own-batch` vs `behind-base`)
- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (js-ts). Principle set: `skills/plan/references/engineering-principles.md`.
- **Target domain(s)**: `fleet`, `tests`
- **Debt**: `46d326c512af`

**Neighbourhood considered**: `classifyUpdatedHead` (`scripts/lib/fleet/serial.mjs`) is the nearest precedent (it fetches run-scoped
refs and proves a head from git objects); the new classifier reuses its ref naming and fetch shape, and is a sibling because it
answers a different question (why is a head behind, not is a head our own update).

## 1. Context

`docs/plans/coordinator-aggregate-ship.md` 2.4 lets the base advance through the batch's own squash commits (`B0`, then `Mi`), but
also refuses any member BEHIND the base as `behind-base`, with branch updates disabled (G2). In a repository that requires
up-to-date branches, every member after the first becomes BEHIND once the batch's own squash lands, and is reported `behind-base`,
which reads as "something foreign moved the base".

**Investigation (measured 2026-12-13).**
- `mergeStateStatus: BEHIND` is only reported when the base requires up-to-date branches, and in that case GitHub rejects the
  merge of a BEHIND head. Reclassifying such a member as "not behind" would only move the failure to the merge call. Landing N
  members in a strict repository needs a branch update (forbidden by G2) or a rebuild or rollup.
- `docs/plans/ship-batch-member-outcomes.md` already lists this as Deferred ("a strict up-to-date repository landing more than
  one member per build"). The inconsistency is a documented limitation with a misleading name, not a bug that loses work.
- CES main has no branch protection, so CES itself never sees BEHIND from its own batch.

## 2. Design

A member BEHIND under a policy run is still refused and never updated. The refusal now names its cause:

| Cause | Code |
|---|---|
| merge-base is on the batch's recorded chain and every commit from it to the tip is on the chain | `behind-own-batch` |
| any commit between the merge-base and the tip is not on the chain | `behind-base` |
| the tip is not the chain tail (foreign landing or rollback; which is not established) | `behind-base` |
| git sees no lag (the head already contains the tip) | `behind-base` (not blamed on the batch) |
| the objects cannot be read | `behind-base` (fails closed) |

`scripts/lib/fleet/behind-class.mjs` owns the classification (one oracle, read-only; its only writes are the run-scoped fetch
refs `classifyUpdatedHead` already uses). `serial.mjs` calls it at the one site that refuses BEHIND under a policy.
`member-outcome.mjs` adds the code to `REFUSED_CODES` and the fault table. No schema version change: the outcome enum widens.
An older checkout reading a record that holds the new code rejects the record (strict schema), which fails closed: nothing is
merged and the train is rebuilt, after accounting for members already merged (the boundary
`ship-batch-member-outcomes.md` section 6 already accepts).

## 3. Out of scope
Landing more than one member per build in a strict repository (Louis's call: it needs a rollup or a GitHub setting).

## 4. Acceptance Criteria
- Member 2, BEHIND only after member 1's own squash, is refused `behind-own-batch`; no `update-branch` call; the run does not halt.
- Member 2, also behind a foreign commit, stays `behind-base` (negative control).
- A first member GitHub calls BEHIND while git sees no lag stays `behind-base`.
- Both plan texts state the split, that strict repositories land one member per build, and that G2 stands.

## Implementation Log
- 2026-12-13: classifier, wiring, outcome code, plan text, tests (fake `gh` over real git objects).
