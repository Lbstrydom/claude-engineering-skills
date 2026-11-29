---
summary: The machine lease - slot, windows, waiting and the journal.
---

# The machine lease

One file, `~/.claude-fleet/lease.json` (or `FLEET_MACHINE_DIR`), shared by every repo's fleet on this machine. It
records the heavy slot (rule 14: one full gate or test suite at a time), the quiet/CI windows repos announce, the
peak-cost hours, a journal of what happened, which repos are waiting, and whose turn it is. It is cooperative: nothing
enforces it, and `hold` and directives outrank it. Exit codes: 0 ok, 3 refused, 1 error (lock contention, unreadable
file), 2 argv.

**The slot is for local CPU/IO-heavy work only**: a full `npm test`, the pre-push gate, an install, a disk sweep. An
API-bound job (`/audit-code`, `/audit-plan`, the Gemini final review) uses the machine for nothing but waiting on a
provider, so it NEVER takes the slot (a chip holding it for "audit-code r1" kept two other lanes waiting, 2026-10-19).

## Verbs

| Verb | What it does |
|---|---|
| `lease acquire [--kind] [--for 1-180] [--pid] [--token] [--note]` | Take the slot. Prints a `token`; pass it to `attach`/`release`/a renewing `acquire` so a stale caller is refused. A refusal queues your repo. A bare `acquire` of a slot your own name still holds LIVE is refused (it would take another session's job): extend with `--token`, and give a second session of the same checkout its own `--id`. |
| `lease attach --pid <n>` | Record the job's pid so a later session can verify it stopped. |
| `lease release [--token] [--end-turn] [--force --reason]` | Give the slot back. `--end-turn` says this repo has nothing further ready, so the queue moves at once - unless another job of the SAME repo is waiting: then it is downgraded to a plain release (the turn stays, the output says so, `--json` has `turnKept`); `lease wait --cancel` first to hand the turn over anyway. `--force` is for an EXPIRED slot a person has judged gone. |
| `lease announce --kind quiet\|ci --until <iso\|+Nm> [--from] [--note] [--over-held] [--over-turn]` | Tell other repos not to run heavy work in a window. |
| `lease announce --clear-window <id>` | Clear a window. Any session may; a clear of another repo's window is recorded. |
| `lease grant --window <id> --until <iso\|+Nm> [--from] [--to <repo>]` | The window's owner lets a repo (or anyone) take the slot inside it. |
| `lease wait [--for <min>] [--note]` / `--cancel` | Say this repo wants the slot (a refused `acquire` says it too). |
| `lease turn --minutes <15-240>` / `--clear` | This machine's turn length (default 60). |
| `lease status` / `lease log [--limit n]` | Read the slot, windows, waiters, turn, peak hours / the journal, oldest first. |
| `lease peak --hours "14:00-20:00[@days],..."` / `--clear` | Peak-cost hours (machine-local). A range runs Mon-Fri unless it names days: `@sat+sun`, `@mon+wed`, `@daily`. One crossing midnight belongs to its start day. |
| `lease run [--kind] [--for 1-180] [--wait 0-720] [--timeout 1-720] [--end-turn] [--priority high] [--ci] [--note] [--outcome-file] -- <cmd> [args...]` | Take the slot (queuing only with `--wait`), run the command, release on every exit, exit with ITS code. See below. |

## Running a command under the lease (`lease run`)

The protocol, `--wait 0`, a `lease run` inside a leased command, exit codes and `--outcome-file`, and CI on a shared host:
`references/lease-run.md`.

## Announce and acquire refuse each other

`acquire` is refused when another repo has a window over the requested minutes. `announce` is refused the other way
round: a window over a slot ANOTHER repo holds is refused with the holder, its job kind and its expiry, so the two
orders of the 2026-10-14 08:06Z race (CES acquired, storyline announced seconds later, both said OK) cannot both
succeed. An expired slot whose job may still run (pid alive, or no pid recorded) still counts, with no end.

- Announce `--from <the holder's expiry>` to start after the job, or
- pass `--over-held` when the window is ALREADY running (a dispatched CI cannot be un-dispatched). It is recorded with
  `overHeld: {holder, repo, until}` and `lease status`/`lease log` say so. Use it to record reality, never to skip a wait.

**A quiet window is a `lease announce --kind ci --until` run by the repo that needs the quiet**, from its own checkout
(a window refuses every repo but its owner), never a chat message: the lease ends it on time, and re-announcing extends it. An end time agreed only in chat is lost to the next compaction.

## Granted gaps

A window refuses every other repo, including one its owner meant to let in. `lease grant --window <id> --until +30m
--to o/b` records a gap inside that window: the named repo (no `--to` = anyone) may take the slot during the gap, and
the window no longer refuses it. Only the window's owner grants, inside the window, at most 5 per window. A request
running past the gap's end is still refused. `--to` names a
repo the lease has already seen; a label two checkouts share is ambiguous and refused. A gap is not a turn: an open gap lets everyone past the window, and the queue still orders them.

## Turns

When two or more repos want the machine, they take turns (the user's 2026-10-14 policy, rule 14): about 60 minutes of
heavy time (`lease turn`), the repo that has waited longest next, a repo's own CI windows and scheduled runs counting as
its time. A FREE slot is not a turn.

- **Waiting.** A refused `acquire` puts the REPO on the waiter list (one entry per repo, 20 at most, 12 hours): `since`,
  the minutes it wants, a refusal count. Further refusals only bump the count. It ends when the repo is granted the slot
  or announces a window starting now (`served`), on `wait --cancel`, after 12 hours, when its runs are reaped
  (`abandoned`), or when it lapses (below).
- **A turn** starts when a repo is granted the slot and lasts until its length runs out. A job running past the end is
  never cut; its next release hands over. After a release the repo keeps the turn **10 minutes** for its next job; **pass `--end-turn` when nothing further is ready**, or the next repo waits out the gap. It works on a FREE slot too (`lease release --end-turn` between jobs yields the turn). If another job
  of your own repo is already waiting, `--end-turn` is downgraded to a plain release (the turn stays with your repo and the
  output says so); `lease wait --cancel` first if you really mean to hand it over.
- **The rule for a fresh grant.** First, same-host CI (below). Then a gap named for the repo; else its own active turn (`in-turn`); else, if another repo's
  turn is active and anyone waits, refused (`turn`: the incumbent goes first); else if nobody else waits, granted; else
  the repo goes if it is the head, or if every repo that has waited longer cannot take the slot right now (`backfill`,
  so a head that cannot fit before a window does not block a shorter job that can). Renewing the running job (or taking
  back your own EXPIRED slot) is never a new job - it starts no turn and does not restart the budget, which counts from the
  turn's first grant - but it is judged by the same rule as if the slot were free: **once your turn is over and another repo
  waits, a renewal is refused** (`turn`, "this lease is not extended"; the job is not cut, finish and `release`). It also
  leaves your repo's own waiter entry alone. The journal's `acquired` entry records the `basis`.
- **Announcing a window** starting within the turn length answers to the same queue; `--over-turn` records one already
  running (naming the repo it overrode; it starts and ends no turn). A window further ahead is not checked.
- **A waiter cannot block the machine.** The head is offered the slot when it could take it. After 15 minutes of
  continuously being able to and not coming, it goes to the back with a new episode (`lapsed`). An offer is withdrawn the
  moment a window or a job makes the head unable to go.

## Same-host CI goes first (`lease run --ci`)

A CI job on a self-hosted runner on THIS machine declares itself: `lease run --ci --wait <1-720>`. Nothing is inferred -
`CI=true` and `GITHUB_ACTIONS` mean nothing - and `--ci` without a wait is exit 2 (a CI that does not wait holds nothing back).

- **While a CI run waits and could take the slot** (no window blocks it), every fresh grant to a non-CI run, from ANY repo,
  is refused `ci-waiting` ("a CI job of o/x ... goes first"); a `lease run` says the command did NOT run (75, outcome
  `not-granted`, code `ci-waiting`), and with `--wait` keeps waiting. CI runs queue among themselves, oldest first; a CI
  grant (`basis: ci`) goes ahead of the turn order and starts no turn. `lease status` marks waiting CI runs.
- **No preemption.** A live holder is never cut and its renewals are never refused for CI: CI gets the slot at the holder's
  release (normally at its next poll, ~30 s). A nested run inside a live lease (`lease-run.md`) runs whatever CI waits.
- **A dead or silent CI waiter** stops holding back when it is reaped: its pid dead (this pid scope), or no poll for 10 min.
- A grant keeps the repo's OTHER waiting runs on its entry (`since` unchanged), so a sibling CI job keeps its place. An entry
  full of CI runners (10) records no further one: it is told so, and holds nothing back.
- A stream of CI jobs can keep local runs waiting: that is the policy; bound it with the runner's own concurrency.
- **Only checkouts running this version hold back.** An older checkout ignores `ci` (below), so its local runs are still
  granted ahead of CI: re-sync EVERY repo that shares the machine, not only the one whose CI declares `--ci`.

## The journal

`journal[]` is a ring of the newest 200 transitions: `acquired` (mode granted/renewed/rotated/taken-over, and why),
`released`, `announced`, `window-cleared` (**same-repo clears too**), `refused`, `waiting`, `wait-ended`, `offered`,
`gap-granted`, `turn-started`, `turn-ended`. `kind` is only ever the transition; the resource is nested (`job.kind`,
`window.kind`). It answers "who had the slot, when, and why was X refused". A lease written before the journal existed
has no history, and `lease log` says so rather than printing nothing. `measureSlotWaits(journal)` (exported) turns it
into slot-wait time for doctor's fit check; an empty journal is `measured: false`, never "nobody waited".

## Older checkouts share this file

Everything above lives in NEW optional keys (`journal`, `waiters` and their `runners`, `turn`, `slotFreedAt`, `turnMin`,
`gaps`, `overHeld`); `events[]` and `kind` keep their original values, which an older checkout's enums require. An older
checkout reads and rewrites the file but ignores the new rules; they take effect per repo once it runs this version.
