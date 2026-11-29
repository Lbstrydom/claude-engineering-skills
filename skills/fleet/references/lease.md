---
summary: The machine lease - slot, windows, waiting and the journal.
---

# The machine lease

One file, `~/.claude-fleet/lease.json` (or `FLEET_MACHINE_DIR`), shared by every repo's fleet on this machine: the heavy
slot (rule 14: one full gate or test suite at a time), announced quiet/CI windows, peak-cost hours, a journal, who waits,
whose turn it is. Cooperative: nothing enforces it; `hold`/directives outrank it. Exit codes: 0 ok, 3 refused, 1 error
(lock, bad file), 2 argv.

**The slot is for local CPU/IO-heavy work only** (a full `npm test`, the pre-push gate, an install, a disk sweep). An
API-bound job (`/audit-code`, `/audit-plan`, the Gemini review) only waits on a provider, so it NEVER takes the slot.

## Verbs

| Verb | What it does |
|---|---|
| `lease acquire [--kind] [--for 1-180] [--pid] [--token] [--note]` | Take the slot; prints a `token` for `attach`/`release`/renewal (a stale caller is refused). A refusal queues your repo. A bare `acquire` of a slot your name holds LIVE is refused: extend with `--token`; a second session of the checkout needs its own `--id`. |
| `lease attach --pid <n>` | Record the job pid (a later session verifies it stopped). |
| `lease release [--token] [--end-turn] [--force --reason]` | Give the slot back. `--end-turn`: nothing further is ready, the queue moves now (see Turns; `--json` has `turnKept` when downgraded). `--force` is for an EXPIRED slot a person has judged gone. |
| `lease announce --kind quiet\|ci --until <iso\|+Nm> [--from] [--note] [--over-held] [--over-turn]` | Tell other repos not to run heavy work in a window. |
| `lease announce --clear-window <id>` | Clear a window (any session; clearing another repo's is recorded). |
| `lease grant --window <id> --until <iso\|+Nm> [--from] [--to <repo>]` | The window's owner lets a repo (or anyone) take the slot inside it. |
| `lease wait [--for <min>] [--note]` / `--cancel` | Say this repo wants the slot (a refused `acquire` says it too). |
| `lease turn --minutes <15-240>` / `--clear` | This machine's turn length (default 60). |
| `lease status` / `lease log [--limit n]` | Read the slot, windows, waiters, turn, peak hours / the journal, oldest first. |
| `lease peak --hours "14:00-20:00[@days],..."` / `--clear` | Peak-cost hours (machine-local), Mon-Fri unless a range names days (`@sat+sun`, `@daily`); one crossing midnight belongs to its start day. |
| `lease run [--kind] [--for 1-180] [--wait 0-720] [--timeout 1-720] [--end-turn] [--priority high] [--ci] [--note] [--outcome-file] -- <cmd> [args...]` | Take the slot (queuing only with `--wait`), run the command, release on every exit, exit with ITS code. See below. |

## Running a command under the lease (`lease run`)

The protocol, `--wait 0`, a `lease run` inside a leased command, exit codes and `--outcome-file`, and CI on a shared host:
`references/lease-run.md`.

## Announce and acquire refuse each other

`acquire` is refused when another repo has a window over the requested minutes, and `announce` the other way round: a
window over a slot ANOTHER repo holds is refused with the holder, job kind and expiry (so the 2026-10-14 08:06Z race cannot
have both succeed). An expired slot whose job may still run (pid alive, or no pid) still counts, with no end. Announce
`--from <the holder's expiry>`, or pass `--over-held` for a window ALREADY running (a dispatched CI cannot be
un-dispatched): recorded as `overHeld: {holder, repo, until}` in `lease status`/`lease log`; never to skip a wait.

**A quiet window is a `lease announce --kind ci --until` run by the repo that needs the quiet**, from its own checkout
(a window refuses every repo but its owner), never a chat message: the lease ends it on time, and re-announcing extends it. An end time agreed only in chat is lost to the next compaction.

## Granted gaps

A window refuses every other repo, even one its owner meant to let in. `lease grant --window <id> --until +30m --to o/b`
records a gap: the named repo (no `--to` = anyone) may take the slot during it. Only the owner grants, inside the window,
at most 5 per window; a request running past the gap's end is still refused. `--to` names a repo the lease has seen; a
label two checkouts share is refused as ambiguous. A gap is not a turn: the queue still orders everyone it lets past.

## Turns

When two or more repos want the machine they take turns (the user's 2026-10-14 policy, rule 14): about 60 minutes of heavy
time (`lease turn`), the longest-waiting repo next, a repo's own CI windows and scheduled runs counting as its time. A free
slot is not one.

- **Waiting.** A refused `acquire` puts the REPO on the waiter list (one entry per repo, 20 at most, 12 hours): `since`,
  minutes wanted, a refusal count. It ends on a grant or a window announced starting now (`served`), `wait --cancel`,
  12 hours, its runs reaped (`abandoned`), or a lapse.
- **A turn** starts at a grant and lasts its length; a job running past the end is never cut, its release hands over. After
  a release the repo keeps the turn **10 minutes** for its next job: **pass `--end-turn` when nothing further is ready**
  (on a free slot too). With another job of your repo already waiting, `--end-turn` is downgraded to a plain
  release, said in the output; `lease wait --cancel` first to hand over anyway.
- **The rule for a fresh grant.** First same-host CI (below); then a gap named for the repo; its own active turn
  (`in-turn`); another repo's active turn with anyone waiting refuses (`turn`); nobody else waiting grants; else the head
  goes, or a repo whose elders cannot take the slot now (`backfill`). Renewing the running job (or taking back your own
  EXPIRED slot) starts no turn and leaves your waiter entry alone, but is judged as if the slot were free: **once your turn
  is over and another repo waits, a renewal is refused** (`turn`; finish and `release`). The `acquired` entry records the `basis`.
- **Announcing a window** starting within the turn length answers to the same queue; `--over-turn` records one already
  running (it starts and ends no turn). A window further ahead is not checked.
- **A waiter cannot block the machine.** The head is offered the slot when it could take it; after 15 minutes of being able
  to and not coming it goes to the back (`lapsed`). A window, a job or a CI marker that stops it going restarts that clock.

## Same-host CI goes first

A CI job on a self-hosted runner on THIS machine declares itself; nothing is inferred (`CI=true`, `GITHUB_ACTIONS` mean
nothing). With the lease tooling in the CI clone: `lease run --ci --wait <1-720>` (`--ci` without a wait is exit 2).
Without it (gitignored tooling): the **CI-running marker** below.

- **While a CI run waits and could take the slot, or a marker is live**, every fresh non-CI grant, from ANY repo, is
  refused (`ci-waiting` / `ci-running`): `lease run` exits 75, the command did NOT run; with `--wait` it keeps waiting. CI runs queue among themselves, oldest first; a CI grant (`basis: ci`) goes ahead of the
  turn order and starts no turn. `lease status` marks waiting CI runs and lists every marker.
- **No preemption.** A live holder is never cut nor refused a renewal; a job granted before a marker appeared overlaps
  that CI. A nested run in a live lease runs whatever CI waits.
- **Stale CI stops holding back**: a CI waiter with a dead pid (this scope) or no poll for 10 min; a marker whose keeper
  died or stopped beating (below).
- An entry full of CI runners (10) records no more. A stream of CI jobs can keep local runs waiting (the
  policy): bound it by runner concurrency. **Only checkouts of this version hold back**: re-sync EVERY repo here.

### The CI-running marker

**One pair per heavy job** (else a later packaged job is unprotected): write after cheap guards (a superseded-run
check: a run about to cancel never holds the host), just before the first heavy step; remove last, `if: always()`.
The keeper beats every 15 s and deletes the marker when the job ends (the runner empties `RUNNER_TEMP`, cancelled jobs
too); a stopped beat counts 3 min more at most, none past the job's `FLEET_CI_MAX_MIN` (default 360). There `lease run`
needs `--ci`. Another runner account needs `FLEET_MACHINE_DIR` = your lease dir, writable by it. First run: the step prints the marker,
`lease status` lists it, then it is gone.

```yaml
      # One pair per heavy job. After cheap guards (a superseded-run check), right before the first heavy step:
      - name: Declare CI running on this host (fleet lease)
        continue-on-error: true
        shell: node {0}
        run: |
          const fs = require('fs'), os = require('os'), path = require('path');
          const raw = process.env.FLEET_MACHINE_DIR, tmp = process.env.RUNNER_TEMP;
          const root = raw === undefined ? path.join(os.homedir(), '.claude-fleet') : raw;
          if (!path.isAbsolute(root)) throw new Error('FLEET_MACHINE_DIR must be an absolute path; no marker written');
          if (!process.env.GITHUB_ENV || !tmp) throw new Error('GITHUB_ENV or RUNNER_TEMP is not set; no marker written');
          const cap = process.env.FLEET_CI_MAX_MIN, maxMin = cap === undefined ? 360 : Number(cap);
          if (!Number.isInteger(maxMin) || maxMin < 1 || maxMin > 360) throw new Error('FLEET_CI_MAX_MIN must be 1-360; no marker written');
          const maxMs = maxMin * 60000;
          const dir = path.join(root, 'ci-running');
          fs.mkdirSync(dir, { recursive: true });
          const id = `${Date.now()}-${process.pid}-${require('crypto').randomBytes(8).toString('hex')}`;
          const file = path.join(dir, `${id}.json`), job = path.join(tmp, `fleet-ci-${id}`);
          fs.writeFileSync(job, '');
          const keep = `const fs = require('fs'), f = ${JSON.stringify(file)}, j = ${JSON.stringify(job)}, t0 = Date.now(); setInterval(() => { if (Date.now() - t0 > ${maxMs} || !fs.existsSync(j)) { fs.rmSync(f, { force: true }); process.exit(0); } try { const t = new Date(); fs.utimesSync(f, t, t); } catch { process.exit(0); } }, 15000);`;
          const k = require('child_process').spawn(process.execPath, ['-e', keep], { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() });
          if (!k.pid) { fs.rmSync(job, { force: true }); throw new Error('no keeper started'); }
          k.unref();
          const rec = { v: 1, repo: process.env.GITHUB_REPOSITORY || 'unknown', pid: k.pid, scope: `${os.platform()}:${os.hostname()}`, at: new Date().toISOString(), until: new Date(Date.now() + maxMs).toISOString() };
          try {
            fs.writeFileSync(`${file}.tmp`, JSON.stringify(rec));
            fs.renameSync(`${file}.tmp`, file);
            fs.appendFileSync(process.env.GITHUB_ENV, 'FLEET_CI_MARKER=' + file + '\n');
          } catch (e) {
            try { process.kill(k.pid); } catch {}
            for (const p of [`${file}.tmp`, file, job]) fs.rmSync(p, { force: true });
            throw e;
          }
          console.log(`fleet: CI marker ${file}, keeper pid ${k.pid}`);
      # ... this job's heavy steps ...
      - name: Remove the CI-running marker (fleet lease)
        if: always()
        continue-on-error: true
        shell: node {0}
        run: |
          const fs = require('fs'), path = require('path');
          const f = process.env.FLEET_CI_MARKER;
          if (!f) process.exit(0);
          if (path.basename(path.dirname(f)) !== 'ci-running' || !/^\d{1,16}-\d{1,10}-[0-9a-f]{16}\.json$/.test(path.basename(f))) throw new Error(`not a CI marker path: ${f}`);
          fs.rmSync(f, { force: true });
```

## The journal

`journal[]` is a ring of the newest 200 transitions (`acquired` with mode and why, `released`, `announced`,
`window-cleared` - **same-repo clears too** - `refused`, `waiting`, `wait-ended`, `offered`, `gap-granted`,
`turn-started`, `turn-ended`); the resource is nested (`job.kind`, `window.kind`). `measureSlotWaits(journal)` gives
slot-wait time for doctor; an empty journal is `measured: false`, never "nobody waited".

## Older checkouts share this file

All of the above is in NEW optional keys (`journal`, `waiters`/`runners`, `turn`, `slotFreedAt`, `turnMin`, `gaps`,
`overHeld`) and `ci-running/`; `events[]` and `kind` keep their old values. An older checkout ignores the new rules.
