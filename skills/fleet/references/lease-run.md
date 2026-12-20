---
summary: lease run - nesting, outcomes, --wait 0, CI on a shared host.
---

# Running a command under the lease (`lease run`)

`lease acquire` then `release` is a protocol every caller has to get right, and two callers did not: a wrapper that ignored a
REFUSED acquire and ran the command anyway (2026-10-14), and a `timeout` wrapper that SIGTERMed the push it was protecting
(2026-10-15). `lease run -- <cmd>` is that protocol in one verb; `sync:pr` uses the same code (as the SOURCE repo, holder `sync-pr:<target>`; its CI window is the TARGET's):

- It takes the slot **exclusively** (a second run under the same session is refused, never silently rotated), recording the
  runner's own pid, then runs `<cmd>` with its argv **verbatim** (no shell; a `.cmd` on Windows needs `cmd /c`) and the child's
  pid attached, so a child that outlives a killed runner still reads as alive.
- **A refused acquire never runs the command.** With `--wait <min>` it queues and retries every ~30 s; when the wait runs out
  it gives up, its repo still queued. **`--wait 0` (the default) never queues**: a refusal neither creates nor refreshes a
  waiter, so it cannot hold your repo's place for 12 h or downgrade a holder's `--end-turn`. It is still the same refusal -
  "don't queue me" is not "jump the queue". Want a place? `--wait <min>`, or `lease wait`. A stop signal while waiting, or
  its launcher gone (parent or up to two further ancestors: a train script killed behind `cmd.exe` counts), ends the wait:
  it leaves the queue, the command does NOT run. The queue reaps a waiting run whose pid is dead or that has not polled for 10 min.
- `--priority high` is for the train, and it orders runs **inside one repo only**: while a high run of a repo waits and could
  go, a fresh grant to a normal run of the SAME repo is refused (`priority`, retried). It never moves a repo ahead of another
  repo's waiter (cross-repo order is the turn rule's, which ignores priority) and never takes a slot from a live holder.
  Cross-repo precedence for same-host CI is `--ci` (`references/lease.md` §Same-host CI goes first).
- It releases on **every catchable exit**: the command finishing, failing, timing out (`--timeout`), or the runner receiving
  SIGINT/SIGTERM/SIGHUP/SIGBREAK. A stop kills the command's whole **process tree** (POSIX process group; Windows `taskkill /T /F`, forced in one call because descendants cannot be found once the root has exited),
  then the slot is released. SIGKILL and power loss cannot be caught: the lease expires and the recorded pid decides takeover.
  A heartbeat renews the lease while the job runs (to `--timeout`, else 12 h): a long run never reads EXPIRED; a job
  whose process tree used no CPU for 30 min stops renewing. `lease status` shows the tree (UTC starts), its CPU and the
  machine's; 85%+ warns of unleased load (so does `lease run`).
  No waiter takes a busy holder's slot; forcing is a person's call.
- `--end-turn` yields the repo's turn on release (use it when nothing further is ready); with another job of the same repo waiting it keeps the turn and logs why.
- The command owns stdout, so `--json` is refused; the lease speaks on stderr, prefixed `fleet lease run:`.
- Windows: `npm`/`npx` run via npm's own entry point; any other `.cmd` (corepack, pnpm, npm global bins) only if it is an exact known launcher, else it and any `.bat` fail naming the path, with argv and cwd.

## A `lease run` inside a leased command

The command's process tree inherits `FLEET_LEASE_RUN_TOKEN`, the token of the lease it runs under. A `lease run` inside that
tree runs its command **without acquiring, queuing, renewing, releasing or touching the turn** ONLY when that token is the
LIVE holder's for the same identity (same checkout, same `--id`); it says so on stderr, and its `--for`, `--kind`, `--wait`,
`--end-turn`, `--note`, `--priority` do not apply (its own `--timeout` still bounds its command). Anything else - the slot
released or taken again, expired, another identity's - reads as **unleased**: it acquires like any other run (inside a live
run of its own identity, that is refused `held`, exit 75). Never set or forward the variable by hand: a bare flag is not proof
the lease is still held.

- The OUTER run owns the heartbeat, the timeout ceiling and the release; it releases when its command (the root it
  started) exits, or after stopping the tree on a stop - it does not wait for descendants the command left running.
- Reuse covers the **process tree**: parallel siblings under one lease all pass through and are **not serialized** against
  each other. A nested command stays in the outer's process group, so the outer's stop reaches every depth; its own
  `--timeout` or stop walks its process tree (POSIX; Windows always stops the whole tree).
- The token is checked ONCE, when the nested run starts; it does not keep the lease. So **wait for nested runs before the
  outer command exits**: one started in the background and left running, or detached on purpose, outlives the release.
- `sync:pr` does not take part: its job runs in the consumer repo, another identity.

## Outcomes

| Exit | Meaning |
|---|---|
| the command's code | it ran and exited (a signal that stopped it is 128 + the signal number) |
| **75** | not granted (held, a window, not your turn, a train or a waiting CI job first), or the launcher died while waiting - **the command did NOT run** |
| **70** | the lease file could not be used (unreadable, newer version, lock contention) - the command did NOT run |
| 124 | `--timeout` stopped it |
| 127 | the command could not be started |
| 130 / 143 | the runner was interrupted / terminated (while waiting: the command did NOT run) |
| 2 | argument error - a bad flag value (`--kind`, `--priority`, `--for` ...) included: **nothing was acquired or queued, and waiting cannot fix it** |

A command may itself exit 75 or 70, or run a refused nested `lease run` whose `The command did NOT run.` line reaches the
same stderr, so neither says which invocation did not run. **`--outcome-file FILE`** does. Pass a path unique to this
run: the runner RESERVES it first (exclusive create, `"state":"running"`); one that exists - an old record, a concurrent run
holding it - is exit 2, left untouched. Never delete a reservation another run holds. At the end it replaces its own reservation with
`{"v":1,"state":"done","invocation":...,"ran":true|false,"outcome":...,"code":...,"exitCode":n,"released":true|false}`.
`outcome` is `ran`, `not-started` (127: the command could not start), `not-granted` (`code` says why), `lease-error` or
`bad-request`; `released: false` or `treeStopFailed` is a wrapper failure beside the command's own exit (a nested run has
`nested: true, released: null`: the outer releases). Only `state: done`
counts: `running` after the runner exited, missing or malformed is **unknown** (killed before writing). The library,
`runUnderLease`, returns `ran` and the same outcomes; `bad-request` is the caller's error, never a refusal.

## CI on a shared host

CES detects no CI, and `CI=true` means nothing to it. Why same-host CI must take part (measured, consumer-reported,
2026-11-28): with CI bypassing the lease and three other repos' sessions working, two PR CI runs failed on step time budgets
with **zero test failures** - one step went from a 10.2 min quiet-host baseline to 24.2 min and timed out at its 26 min
budget; another ran 1.93x its 10m19s baseline into its 20 min budget, foreign load measured at 52 → 110 CPU-seconds per
minute. A lease that cannot see CI cannot prevent that; the gate failed on innocent content.

- **Remote CI** (hosted runners, another machine) does not run `lease run`: it competes for nothing here.
- **CI on THIS machine** (a self-hosted runner) participates: ONE `lease run` around its heavy phase (install + tests), not
  one per step. On GitHub Actions: `--outcome-file "$RUNNER_TEMP/lease-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$GITHUB_JOB.json"`.
- Map the file, never the exit code. `not-granted` → **not run (slot busy)**: fail the check with that message, so a re-run
  is the remedy - never `neutral` or `skipped`, which satisfy a required check, and never "tests failed". `bad-request`,
  `lease-error`, `not-started` and unknown → a CI configuration error. `ran` → the command's `exitCode` decides the test
  result; `released: false` or `treeStopFailed` additionally fails the job as an infrastructure error, reported beside it.
- Declare it: `lease run --ci --wait <min>`. While it waits, no repo's local run is granted the slot fresh, so CI takes it
  at the holder's release (`references/lease.md` §Same-host CI goes first). A busy holder is never preempted, so CI still
  waits out a run already holding the slot - and a queued job holds the only runner while it waits. Size `--wait` to the
  longest local run you accept, and say so in the repo's CI docs.

## The host gate: the lease measures the machine

A fresh grant (`lease run`, `lease acquire` without `--token`, `sync:pr`) first measures the HOST: kernel CPU busy over 3 s and,
on Windows, free COMMIT (error 1455 is commit running out). CPU ≥ `FLEET_HOST_CPU_MAX_PCT` (90) or free commit/memory below
`FLEET_HOST_MEM_MIN_FREE_MB` (4096) refuses it `host-busy` (exit 75, queued, retried while `--wait` lasts); renewals are never
refused. Unmeasured is said and not held back; `FLEET_HOST_LOAD=off` disables it, said. `lease status` ends with `may start heavy now: yes|no - <reason>` (slot AND CI markers AND host load; also `--json` `verdict`): that line answers "may I start", never `heavy slot: FREE`. It and the gate's `check` share one reading (`measureAndAssess`).
Why the kernel counter, not per-process sums: a per-process sample misses workers that exit inside it (measured 2026-12-05).

- **Audits** take no slot but wait for capacity (`AUDIT_HOST_WAIT_MIN`, 15) and exit **75 NOT RUN** before any provider call.
  Inside a pre-push step (`PREPUSH_STEP_DEADLINE_MS` set) one reading decides: the step's budget is the audit's own.
- **CES pre-push** runs its checks under the slot (`AUDIT_PREPUSH_LEASE_WAIT_MIN`, 20); not granted is `NOT RUN`, push refused.
- **A consumer's own heavy pre-push** (`.githooks/pre-push.local`): wrap it in `fleet lease run --wait <min> --`.

**Same-host CI in an isolated WSL distro** (interop and automount off) cannot read the lease or see Windows load; its own
load IS visible to Windows. Wire it with `node scripts/fleet-host-gate.mjs`, which needs only node and copies as three files
(`fleet-host-gate.mjs`, `lib/cli-entry.mjs`, `lib/host-load.mjs`, same relative layout; pin their sha256):

1. Windows scheduled task, every minute, one per distro (PowerShell; `$ces` is the CES checkout, `$distro` e.g. `wine-ci`):
   `node "$ces\scripts\fleet-host-gate.mjs" publish --to "\\wsl.localhost\$distro\var\lib\fleet-host"`
   (the folder must exist and be writable by the distro's default user).
2. In the distro, as the runner's job-started hook (`ACTIONS_RUNNER_HOOK_JOB_STARTED`) or the job's first step:
   `node /opt/wine-ci/bin/fleet-host-gate.mjs gate --wait 30 --require-host --snapshot /var/lib/fleet-host/host-load.json`
3. Install check, in the distro: the same command with `--wait 0`; it must print a fresh, fully measured host reading.

`gate` waits while the VM OR the host snapshot is busy and exits **75 NOT RUN - machine busy** when the wait runs out: fail the
job with that message (a re-run is the remedy, never `neutral`/`skipped`). `--require-host` treats a missing, stale (> 2 min)
or partly unmeasured snapshot as busy, and after 5 minutes of that with nothing busy ends with 75 `the host's load could not be
measured` (fix the reading); without it the gate is fail-open and says so. Load that rises between two snapshots is not seen,
and runners can start together on one idle snapshot: load shedding at admission, not a reservation.

A second heavy slot and reclaiming an idle one: `lease-slots.md`.
