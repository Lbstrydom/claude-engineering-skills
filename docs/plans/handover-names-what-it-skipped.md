# Plan: handover names what it skipped, and gives every repo its own time
- **Date**: 2026-12-30
- **Status**: In progress
- **Author**: Claude + Louis
- **Scope**: backend (fleet CLI, skill prose; no UI)
- **Target domain(s)**: `fleet`, `skills-content`

## 1. Context

`fleet handover winddown`, `prepare` and `receive` measure several repos in order. All repos share one 120 s deadline
(`UNREGISTERED_BUDGET.handoverMs`), so a large first repo starves the ones after it. The per-claim checks ignore the deadline
altogether. Nothing prints until the end, the skipped items are counted but not named, and exit 3 means both "work blocks the
switch" and "something was not measured".

Measured before (2026-12-30, `node scripts/fleet.mjs handover winddown` from this repo, 4 repos in scope): 190 s, exit 3, no output
until the end; three of four repos not fully measured (504, 301 and 3 worktrees or branches not probed, none named).

This is the second of three PRs for people who only have VS Code; a coordinator there runs handover by hand and sees only the
terminal. It extends [fleet-handover-winddown.md](fleet-handover-winddown.md) and [fleet-handover.md](fleet-handover.md).

## 2. Decisions

1. **One budget per repo.** `handoverMs` stays 120 s but starts when that repo's turn starts, and covers everything `repoState`
   does for it, claim checks included. `FLEET_HANDOVER_REPO_TIMEOUT_MS` raises it (positive integer up to 2^31-1; anything else
   means the default). `fleet status` keeps its own 60 s budget and behaviour. The `gh` queries keep their own 30 s limit: a call
   already running is not cut short. The first listing of worktrees and branches also runs whatever the budget says, under git's own per-call limit:
   without it nothing that was skipped could be named.
2. **Claim checks do only what handover uses.** The per-claim `archiveReport` call takes the deadline, and skips the PR query, the
   size walk and the stash list, whose results handover drops. The risk counts do not change.
3. **Progress on stderr**, one line when a repo starts and one when it ends (position, name, seconds, what was not measured), plus
   one per consumer-bundle check. Stdout and `--json` are unchanged by it.
4. **Exit 5 = nothing blocks, but something was not measured.** Exit 3 keeps meaning "a blocking step remains" and wins when both
   apply; the text names both. One item can be both (a probe that
   failed after finding files at risk). New result code `unmeasured`.

   | Condition | Class |
   |---|---|
   | live claim not parked, context missing or stale, bundle behind, unregistered work holding files or local-only commits, memory conflict, scheduler step unconfirmed | blocking (3) |
   | repo state or registry unreadable, items not probed, item whose probe failed (verdict row `1a`), memory folder unreadable, bundle state unknown | not measured (5) |
   | a newer manifest exists, or that check failed; another receive holds the lock | refused before the work ran (3, unchanged) |

   Rejected: reusing 1 (it means the command failed) and 4 (a red test run in `land`).
5. **Unprobed items are named.** The scan returns each one (`worktree <path>` or `branch <name>`). Text shows the first 5 and how
   many more; the handover markdown shows 20; `--json` and the manifest carry all of them (a new optional manifest field, so older
   manifests still parse).
6. **The message names the real limit.** A git call cut short because the shared deadline was nearly spent says so and names the
   variable that raises THAT limit, never `FLEET_GIT_STATUS_TIMEOUT_MS` unless that per-call limit was the cause.
7. **An ambiguous source repo names its candidates** and `CLAUDE_AUDIT_LOOP_DIR`, in winddown as well as prepare (winddown says
   nothing today).
8. **Participant rules: the duplicate 4b.** The LANDING rule becomes 4c and moves after 4b, so every existing reference to 4a and
   4b (the gate-slot rule) stays right.
9. **Model rules name a role, then a fallback.** Strong role (coordinate, analyse, plan): the newest Opus the host offers. Worker
   role (audit, implement, land): the newest Sonnet, medium effort. If the host does not offer it, take the closest model it does
   offer, say which one and why once, and carry on. A session still stops when it is on the strong model past planning AND the
   worker model is on offer: that is the user's cost rule and does not change. Exact ids stay in one table, as today's examples.

## 3. Acceptance

1. With a slow first repo, the second repo is still measured (fails on the shared deadline).
2. A claim check past the deadline makes no git call and reads as not measured.
3. Blocking only → 3, unmeasured only → 5, both → 3 with both named; for winddown, prepare and receive.
4. Unprobed items appear by name in text, JSON and manifest; a manifest without the field still parses.
5. A probe clipped by the shared deadline does not name `FLEET_GIT_STATUS_TIMEOUT_MS`; one that hit its own limit does.
6. An ambiguous source names every candidate.
7. Winddown on this machine is run again and the before and after figures are recorded in the PR.

## 4. Files

`scripts/lib/fleet/unregistered.mjs`, `scripts/lib/fleet/handover.mjs`, `scripts/lib/fleet/handover-winddown.mjs`,
`scripts/lib/fleet/handover-winddown-cmd.mjs`, `scripts/lib/fleet/handover-render.mjs`, `scripts/lib/fleet/lifecycle.mjs`,
`scripts/lib/fleet/worktree-status.mjs`, `scripts/lib/fleet/result.mjs`, `scripts/lib/fleet/handover-budget.mjs` (new, small),
`scripts/fleet.mjs`; the fleet references `handover`, `handover-winddown`, `participant-rules`, `model-per-phase`, `coordination` and
`coordinator-playbook` under `skills/fleet/references/`; `docs/reference/environment-variables.md`; tests under
`tests/fleet-handover*.test.mjs` and `tests/fleet-unregistered.test.mjs`.

## 5. Out of scope

`handover prepare --to vscode`, `touch --all` and rollup-claim clean-up wait until after the tooling freeze (2027-01-25). Repos are
still measured one after another: running them at the same time would need async git calls throughout, and the per-repo budget
removes the starvation without it.
