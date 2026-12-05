# Audit summary: budget-second-crossing

- **Plan**: [budget-second-crossing.md](./budget-second-crossing.md)
- **Date**: 2026-12-05
- **Code audit SID**: `audit-code-1796456649982-296468`

## Plan audit

GPT, 3 rounds (H9 M4 → H5 → H2 M2), every finding accepted and fixed. Gemini final gate, 2 rounds (the cap): round 1
raised 2 HIGH and 1 MEDIUM, all fixed; round 2 raised 1 MEDIUM (a design defect), fixed in place. Louis approved the
five decisions on 2026-12-05, changing #2: a net-neutral move needs no evidence, measured from file sizes.

## Code audit

| Round | Scope | H | M | Accepted / fixed | Dismissed |
|---|---|---|---|---|---|
| 1 | branch diff vs `origin/main` (47 files) | 14 | 27 | 31 | 10 |
| 2 | R1 fix commit | 2 | 4 | 6 | 0 |
| 3 | R2 fix commit + suite fixes | 2 | 1 | 2 | 1 |

What the rounds changed:
- **Fail closed everywhere.** These are now `unmeasured`, never a pass:
  - a train context with no check wired
  - a malformed fleet document
  - `--report` that could not measure
  - a deleted baseline
  - a census of an empty domain
  - a run out of time
- **Dates.** The evaluation date is capped at the present, so a future-dated commit cannot stretch the gap.
- **Own properties.** Only own properties are read in history, ceilings, pointers and member rules.
- **Credit.** Move credit is shared across units as a fraction of each deletion.
- **Time budget.** Every git subprocess runs under the remaining time budget. gh has its own timeout, plus a shared
  budget for PR-body reads in fleet mode.
- **Census scope.** The census reads JS and TypeScript importers. CommonJS `require()` is out of scope, so `.cjs`
  members read `unmeasured`.
- **Evidence order.** A failing census no longer hides a valid split.
- **Skill text.** The synced skills name the destination branch rather than `origin/main`. `/ship-checked` no longer
  requires the policy file, so a repo that has not adopted the rule still ships.

**Dismissed with reasons (ledger).**
- Synced tool paths: the sync rewrites them.
- The adopting PR: it is already judged by its head config.
- Full-history walk cost: an approved plan decision.
- The override text: approved verbatim.
- The selfcheck order: the repo convention.
- Adjacency markers: a tool limit, not a defect.
- Per-key glob cost: the glob lists are small, hand-written policy.
- The `domain-tagger` import: dismissed in round 1, but the full suite's layering test proved it wrong. It was replaced
  with the shared-lib glob matcher.

**Red-then-green.**
- These guards were each reverted to watch the test fail, then restored:
  - the 30-day window
  - the move credit
  - the future-date cap
  - own-property history
  - the census/split precedence
  - the pointer and member-rule lookups
  - the train refusal
- Positive control on a clone of CES:
  - a second raise exits 1
  - with the override line, exit 0
  - a branch cut before the landed raise exits 1
  - each run took about 1.6 s (measured, 5 runs, Windows)

## Final gate

Gemini (`gemini-4-neon`), round 1: **APPROVE**, gate `approve`, 0 blocking, 0 debt. Its coverage note: 1,738 changed
lines were never shown to the reviewer, so the approval covers only the examined files.
