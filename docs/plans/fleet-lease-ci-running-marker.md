# Plan: a same-host CI job declares "CI running" with a marker file, no lease tooling in the CI clone
- **Date**: 2026-11-29
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM library + CLI; docs)
- **Target domain(s)**: `fleet`
- **Depends on**: docs/plans/fleet-lease-ci-cross-repo-holdback.md

Source: a consumer whose GitHub Actions runner is self-hosted on the developer machine. The lease tooling lives in the
consumer's gitignored `scripts/.claude-skills/`, so a CI clone never has `lease run`, and #552's `lease run --ci` cannot be
called from CI at all. Measured (consumer-reported, 2026-11-28/29): seven CI runs lost in one day, each 20-40 min of the
single runner; six were caused by local load from OTHER repos, none by content. A quiet-host control showed the lease
wrapper itself adds nothing.

Louis chose this design over (a) hydrating CI from a machine-local checkout (couples a required check to a local path) and
(b) a tracked lease client in each consumer (a second copy of lease code).

Out of scope: preemption of any kind; CI detection from the environment (`CI`, `GITHUB_ACTIONS` are never read); the
consumer's workflow edit (it pastes the snippet after this lands); taking the CI job's own work into the slot (the marker
holds local runs back, it does not lease anything).

## 1. Context Summary

Citations at `c3503940` (main, includes #550, #552, #553).

### What exists

- `machineDir` (`scripts/lib/fleet/lease-model.mjs:71`) is the one resolver of the lease directory: `FLEET_MACHINE_DIR`
  (must be absolute; empty or relative throws `LeaseConfigError`), else `<home>/.claude-fleet`. The env name and the
  default folder are string literals inside the function.
- `currentScope()` (`lease-model.mjs:102`) is the pid namespace: `${os.platform()}:${os.hostname()}`.
- `decideAcquire` (`scripts/lib/fleet/lease.mjs:44`): validate → `settleQueue` → exclusivity → stage 1 `admissionCheck` →
  for a FRESH grant only (`!(cur && mine)`): stage 2a `ciPrecedence` (`lease-turns.mjs:221`, #552), then `turnRule`, then
  stage 2b `higherWaiting`. A renewal/rotation never reads stage 2a (no preemption). Refusals that mean "wait" go through
  `waitRefusal`, which queues the repo.
- `reapRunners` (`lease-model.mjs:422`) is the orphaned-waiter rule: a runner is gone when its pid is dead in THIS scope
  (`r.scope === probe.scope && !probe.isPidAlive(r.pid)`) or it has not polled for `runnerStaleMs`. `isPidAlive`
  (`scripts/lib/file-lock.mjs:84`) treats `EPERM` as alive, so a process of another OS account still reads alive.
- `settleOffers` (`lease-turns.mjs:124`) lapses an offered head to the back after `claimMs` (15 min) of being continuously
  able to go and not coming; "able" is `admissionCheck` only.
- `runUnderLease` (`scripts/lib/fleet/lease-run.mjs`) decides through `runDecision(transact, dir, (lease) =>
  decideAcquire(...))`, inside `lease.lock`; `RETRYABLE` (`:66`) lists the codes it keeps waiting on; a wait that ends
  ungranted is exit 75 "did NOT run". `cmdLease` `acquire` (`lease-cmd.mjs:310`) is the one-shot path (exit 3 on refusal).
- `CONSUMER_HYDRATE_NPM_SCRIPT` (`scripts/lib/worktree-preflight.mjs:48`) is the precedent for a consumer-pasted line kept
  as ONE constant and pinned byte-for-byte in the doc that quotes it.

### Neighbourhood considered

`get-neighbourhood` (k 8): `classifyHeavy` (`precedent`, above-floor-cluster) — the pid-evidence rule (a takeover needs a
recorded pid, in the same scope, that is dead). The marker reuses that evidence rule via the predicate `reapRunners`
already applies, extracted rather than copied (D3). `readLease`, `admissionCheck`, `decideAttach`: `review`.

## 2. Proposed Architecture

> **Revision R (2026-11-29), supersedes the liveness text below where they differ.** Three requirements from the consumer
> that adopts this first, relayed by the CES coordinator, and code-audit R1:
> 1. **Placement**: the write step goes after cheap guards (a superseded-run check, environment pinning) and right before the
>    job's FIRST HEAVY step - not "first step" - so a run about to cancel itself never holds the host. Said in the snippet's
>    own comment and in `lease.md`.
> 2. **Tight expiry on the cancelled-job path** (four of one day's runs ended cancelled, timed out or superseded): the keeper
>    BEATS - it touches the marker's mtime every 15 s - and watches a sentinel it wrote in `RUNNER_TEMP`, which the runner
>    empties at the end of every job (cancelled and timed-out ones included) and at the start of the next. On the sentinel's
>    disappearance it deletes the marker and exits. The reader treats a marker whose beat is older than
>    `LIMITS.ciMarkerStaleMs` (3 min) as `stale`: not honoured, reclaimable. So a leftover marker holds back at most one
>    beat after the job ends when the keeper survives, and at most 3 min when the keeper itself was killed (or immediately,
>    same scope, by its dead pid). The 3 h max age is replaced: a marker carries `until` = written + the job's
>    `FLEET_CI_MAX_MIN` (the job's `timeout-minutes`, 1-360; an invalid value fails the step), else `LIMITS.ciMarkerMaxMs`
>    (6 h, GitHub's default job timeout) - the bound for a runner killed outright with its keeper alive. Reclaim deletes only
>    a dead, expired or 6-h-silent marker, never a merely stale one (its keeper may beat again after a host resumes:
>    code-audit R2 H1). A marker dated in the
>    future (mtime or `at` more than 3 min ahead) is `implausible`: not honoured, said (code-audit R1 M5).
> 3. **One write/remove pair per heavy job**: workflows have several heavy jobs (a later packaged job, 18 min measured, would
>    otherwise run unprotected). The snippet is a per-job unit and says so in its first line.
>
> The D5 claim clock (code-audit R1 H1): a marker restarts it only when the earliest honoured marker began less than
> `claimMs` after the offer; a head already able to go for the whole claim period before CI began lapses as before.
> D7a on POSIX (code-audit R1 M3): the shared folder is setgid to the shared group and the runner's umask leaves group read
> (`002`), so markers are readable by the developer; the doc's first-run check (`lease status` lists the marker) is the
> acceptance test.
> Tests added: a cancelled job (sentinel removed: the marker is gone within a few beats, the keeper exits); the remove step
> ends the keeper; a stopped beat stops counting at 3 min (both sides of the bound); `until` and future dates; the claim
> clock with CI starting before and after the claim deadline.


### D1 — The marker: one file per CI job, in `<lease dir>/ci-running/`

- Path: `<machineDir>/ci-running/<epoch-ms>-<pid>-<16 random hex>.json`. One file per job - the random part keeps two jobs
  in different pid scopes (Windows and WSL sharing the folder) from ever sharing a name - so no lock is needed; written by tmp + rename, so a reader never sees a half-written record.
- Record: `{v: 1, repo, pid, scope, at}` — `repo` is `GITHUB_REPOSITORY` (display only, never compared), `pid` is the
  job's KEEPER (D2), `scope` is computed with the same expression as `currentScope()`, `at` is the write time (display).
- Off-host CI writes nothing on this machine, so nothing changes (no marker, no code path difference).

### D2 — Liveness: a keeper process, a dead-pid check, and a hard max age

A step's own process exits at the end of the step, so its pid cannot say whether the JOB still runs, and finding the job's
`Runner.Worker` ancestor needs OS-specific process queries (the host-lock snippet does it with `Win32_Process`). With node
built-ins only, the first step spawns a detached keeper (`process.execPath -e ...`, `stdio: 'ignore'`, `windowsHide`,
`cwd: os.tmpdir()`) whose pid is recorded. The keeper polls every 15 s and exits when the marker file is gone or the max
age has passed. It dies with the job: the remove step deletes the file (keeper exits on its next poll), and the Actions
runner terminates processes a job leaves behind at job end; a machine crash kills it too. Then:

| Marker | Honoured? |
|---|---|
| file age (mtime) > `LIMITS.ciMarkerMaxMs` (3 h) | no — `expired` |
| same scope, keeper pid dead | no — `dead` |
| same scope, keeper pid alive | yes — `live` |
| another scope (WSL beside Windows) | yes until max age — `unverifiable` (nothing here can probe that pid) |
| unparseable / wrong shape | yes until max age — `unreadable` (never read as "no CI"; bounded) |
| not a marker name, not a regular file (symlink, dir, a `.tmp`) | ignored |

Age is measured from the file's mtime, the one clock both a readable and an unreadable marker carry. Pid reuse (a dead
keeper's pid recycled) can only keep a marker honoured until its max age: bounded, documented. 3 h is well above the 20-40
min jobs measured; a job longer than 3 h loses its hold-back after 3 h (said in the doc).

The marker DIRECTORY itself: absent → no markers; present but unreadable → `measured: false` with its reason, no hold-back
(fail open: nothing would ever bound it), said in `lease status` and logged once by `lease run`.

### D2a — Write-step lifecycle: ordered, with rollback

Order, each step only after the previous succeeded: (1) resolve the folder (D7 rules) and require `GITHUB_ENV`, writing
nothing otherwise; (2) spawn the keeper and require its pid; (3) write `<name>.json.tmp`, rename to `<name>.json`; (4)
export `FLEET_CI_MARKER=<path>` to `GITHUB_ENV`. A failure at (3) or (4) kills the keeper and removes the tmp/marker
before the step fails, so no marker is ever left without a path for the remove step, and no keeper without a marker. An
export that failed part-way may leave a partial line; nothing trusts it: the remove step deletes only a path that is a
marker name in a `ci-running` folder, and the D6 guard fires only when the variable names a marker file that EXISTS. The keeper's own rule: it exits when its marker is absent AFTER having been seen once, or when it was never seen
within a 60 s startup grace, or at the max age - so a keeper polling before publication does not exit early, and one
whose publication failed silently still exits. Remove step (`if: always()`, which also runs on cancellation): delete the
marker; the keeper exits on its next 15 s poll. The Actions runner's end-of-job cleanup of left-behind processes is a
second, independent bound, not relied on.

### D2b — Entry-level reads are race-safe and fully classified

| Per entry | Outcome |
|---|---|
| vanished between listing and `lstat`/`open` (`ENOENT`) | absent (its job ended) |
| `lstat` not a regular file (symlink, folder, FIFO) | ignored, never followed |
| `lstat` mtime older than the max age | `expired` from the `lstat` alone: never opened, never counted toward the capacity |
| `lstat` fails otherwise | `indeterminate`: NOT honoured (no mtime, so no bound), named in status and logged |
| opened, but `fstat` identity (`dev`/`ino`) differs from the `lstat` (substituted between the two) | `indeterminate` |
| read fails, or more than 4 KiB (a marker is ~200 bytes) | `unreadable`: honoured until its max age by the `fstat` mtime |

The open is `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` where the platform defines those flags (POSIX), so an entry replaced by a
symlink or a FIFO after the `lstat` neither follows nor blocks; then `fstat` must say regular file with the `lstat`'s
identity. Windows defines neither flag and has no FIFOs in a folder; it keeps the identity check. The mtime and the bytes
come from the SAME open file descriptor.

### D2c — Bounded: reclaim and capacity

Every entry is `lstat`-ed (cheap, no content read); an expired one is classified from that alone and never counts. Only
UNEXPIRED entries are opened, at most 200 per read, oldest first; more than 200 unexpired markers holds back (fail closed:
`overflow`, said; the overflow is itself an honoured entry of the result, so `ciRunning(now)` is non-empty even when every
opened entry is dead). That state is bounded by the max age whatever happens to deletes: each of those files expires within 3 h
of being written and then stops counting. Separately, the lease's mutating commands reclaim best-effort - they delete
markers classified `expired` or `dead`; a delete that fails (another account's file) is left and stays ignored. Names
carry a random part (D1), so a reclaimed name is never a live job's.

### D3 — Reuse, not a new liveness system

- `provedGone(rec, probe)` = `rec.scope === probe.scope && !probe.isPidAlive(rec.pid)` is extracted from `reapRunners`
  into `lease-model.mjs` and used by both (no behaviour change for runners).
- The max age is a new `LIMITS` entry beside `runnerStaleMs`; the snippet's keeper embeds the same constant.

### D4 — The rule: stage 2a' in `decideAcquire`

The markers travel on the PROBE, the injected environment evidence every decision and every `settleQueue` already
receives (`{scope, isPidAlive}`): `probe.ciRunning(now)` returns the honoured markers. `defaultProbe()` has none (so every
test, read-only view and older call site is unchanged); `withCiMarkers(probe, dir)` (in `lease-ci-marker.mjs`) adds a
reader of `<dir>/ci-running/`, called inside the transaction under `lease.lock`, the same way `isPidAlive` is I/O behind
the probe. In `decideAcquire`'s fresh-grant branch, BEFORE `ciPrecedence`:

- a non-CI request (`req.ci !== true`) with `ciRunning.length > 0` is refused **`ci-running`** through `waitRefusal`
  (queues the repo, like `ci-waiting`): "CI is running on this host (o/x since HH:MM): a fresh heavy run waits for it to
  end". Stated from ANY repo, the CI's own repo's local checkout included.
- a CI request (`lease run --ci`) is not held back by markers (it is ordered by #552's stage).
- a renewal, rotation, heartbeat or nested re-entry never reaches it: a live holder is never preempted or refused its
  extension. A local job granted before the marker appeared keeps running; CI and it overlap (accepted: no preemption).
- `ci-running` joins `RETRYABLE`, so `lease run --wait N` keeps waiting; an ungranted end is exit 75, outcome
  `not-granted`, code `ci-running`, "The command did NOT run." A one-shot `lease acquire` is refused (exit 3) and queued.

### D4a — The publication race, stated

The marker writer takes no lock (a lock would need the lease tooling the CI clone lacks - the problem itself). A fresh
grant whose decision read the folder, under `lease.lock`, before the marker was renamed into place is a pre-publication
grant: the same class as a grant made before the job started, so it runs and is not preempted. The window is one
decision (milliseconds); every decision after the rename sees the marker. The doc states the guarantee as "fresh grants
decided after the marker exists"; a test pins both sides of it (folder read before vs after the write).

### D5 — A held-back head does not lapse while CI runs

`settleOffers` treats "`probe.ciRunning(now)` is non-empty" like a blocking window for the offer's continuity (restarts
`offeredAt`, persisted) - but only for an offered entry with no waiting CI run (`runners[].ci`): a CI run is not held back
by a marker (D4), so its entry could go, and its claim clock keeps running. Every caller that mutates the lease builds the marker-aware probe: inventory at `c3503940` -
`cmdLease` (all sub-commands: acquire, attach, release, announce, grant, wait, turn, peak), `runUnderLease` (acquire,
heartbeat, release, withdraw), `lease-workgone.mjs` (`work-gone` settle), and `sync-pr.mjs` through `runUnderLease`. So a
release, announce or wait by another session during CI cannot lapse a near-expiry offer either.
Continuity across a period with NO decision at all (nobody touched the lease during the whole CI run): the first settle
after the marker is gone cannot see that CI ran, so a head offered before CI may lapse then. Stated, bounded (it goes to
the back and keeps waiting), and only reachable when no session polled during the run - a waiting `lease run` polls
every ~30 s, so its own head never hits it. A test pins a near-expiry offer settled by a RELEASE under a marker (no lapse).

### D6 — A `lease run` inside a marked job must say `--ci`

The remove step needs the marker path, so the write step exports `FLEET_CI_MARKER=<path>` through `GITHUB_ENV`. A non-CI
`lease run` in that job would be held back by its own job's marker until its wait ran out. `cmdRun` (CLI) refuses that up
front, exit 2: "this job declared CI running (FLEET_CI_MARKER): pass --ci" - only when the variable names an existing
marker file (a marker name, in a `ci-running` folder); a stale or partial value is ignored. This reads the marker's own declaration, not
`CI`/`GITHUB_ACTIONS`.

### D7 — The snippet: generated from one constant, pinned in the doc

`scripts/lib/fleet/lease-ci-marker.mjs` (new) exports `CI_MARKER_WORKFLOW_STEPS`, the two YAML steps, built from:
`MACHINE_DIR_ENV` / `MACHINE_DIR_NAME` (new exports of `lease-model.mjs`, which `machineDir` itself now uses — the single
source, never retyped), `CI_MARKER_DIR`, `CI_MARKER_ENV`, and `LIMITS.ciMarkerMaxMs`. Both steps are `shell: node {0}`
(node built-ins, same on Windows and POSIX runners), `continue-on-error: true` (a marker problem is a visible warning,
never a failed CI job). The write step mirrors `machineDir`'s rules exactly: unset → `<home>/.claude-fleet`; set but not
absolute (empty included) → fail the step (continue-on-error) without writing. It requires `GITHUB_ENV` before writing
anything. The remove step runs `if: always()` and deletes only a path whose parent folder is `ci-running` and whose name
is a marker name. `skills/fleet/references/lease.md` quotes the constant byte-for-byte; a test pins it (D8).

### D7a — Ownership across accounts

A runner service under another OS account (its home differs) must get `FLEET_MACHINE_DIR` set to the same shared path as
the developer's sessions — the same requirement `machineDir` already documents for two users and WSL. The ownership model
is chosen so that no file is ever written by two accounts: each CI job creates and deletes ONLY its own marker; CES only
lists, reads and (D2c) best-effort deletes, and a failed delete is ignored. The permission contract therefore needs only:
every runner account can create files in `ci-running/` (and create the folder once), and every developer account can list
and read it. On Windows a folder under `C:\ProgramData` meets this by inheritance (Users may create; the creator owns its
file); on POSIX a shared group with `g+rwx` on the folder. Diagnostics: a write failure is a visible failed step naming
the error; an unlistable folder is `UNMEASURED` in `lease status`; an unreadable file is named there with its error. A
two-account run is the consumer's first-run verification (no second account exists in this repo's CI) — documented,
reported here as unverified, never claimed.

### D8 — Tests (same commit, each with a positive control)

`tests/fleet-lease-ci-marker.test.mjs`:
1. A live marker refuses another repo's fresh non-CI grant `ci-running` (queued); control: same lease, no marker → granted.
2. An expired marker (mtime past max age) and a dead-keeper marker are not honoured; control: the same files fresh with a
   live pid are honoured; another-scope and unreadable markers are honoured until max age.
3. A live holder is never preempted: its token renewal under a live marker is granted (`renewed`); control: a fresh
   grant to another repo at the same instant is refused.
4. A CI request (`ci: true` runner) is not held back by a marker; control: the same request without `ci` is.
5. A held-back head does not lapse during a > 15 min marker; control: without the marker it lapses.
6. Round trip: the generated write script, run by node from a temp file with `FLEET_MACHINE_DIR`/`GITHUB_ENV` set, writes
   a marker `readCiMarkers` honours with `scope === currentScope()`, and `decideAcquire` refuses on it; killing the keeper
   turns it `dead`; the generated remove script deletes it. The keeper is always killed in cleanup.
7. Off-host / nothing written: no `ci-running` dir → no markers, decision identical to a call without `ciRunning`.
8. `lease.md` contains `CI_MARKER_WORKFLOW_STEPS` verbatim; the constant names `MACHINE_DIR_ENV`/`MACHINE_DIR_NAME`.
9. Lifecycle (D2a): `GITHUB_ENV` unset, a relative `FLEET_MACHINE_DIR`, and a `GITHUB_ENV` that cannot be appended (a
   folder) each leave no marker and no keeper; control: the valid run leaves both.
10. Entry reads (D2b/D2c): a symlink, an oversized file, a vanished entry, a FIFO (POSIX only; skipped on Windows with
    the reason); reclaim deletes expired/dead and keeps live; 201 unexpired files hold back as `overflow`, while 250
    EXPIRED files plus one live marker read as exactly that one live marker; control: 3 files read normally.
11a. D5 CI head: under a live marker an offered entry whose waiting run is `ci` still lapses after `claimMs`; a local head
    does not.
11. D5 inventory: a near-expiry offer settled by a release under a marker does not lapse; control: without it, it lapses.
12. D4a: a decision on a folder read before the marker exists grants; the next one refuses.
CLI: `FLEET_CI_MARKER` set + `lease run` without `--ci` → exit 2; with `--ci` it proceeds (control).

Not verifiable here, reported as such: the real Actions runner (job-end process cleanup, cancellation, `shell: node {0}`
on the consumer's host). The consumer's first marked run is that verification; the doc says what to look for (the
step's `marker ... keeper pid` line, `lease status` showing it, and the marker gone after the job).

## 6. Sustainability Notes

One reader, one constant, one evidence predicate shared with runners. The marker is a declaration file, not a second lease:
it never takes or holds the slot, so it cannot wedge the queue beyond its max age.

## 7. File-Level Plan

- `scripts/lib/fleet/lease-model.mjs` (modify): `MACHINE_DIR_ENV`, `MACHINE_DIR_NAME`; `LIMITS.ciMarkerMaxMs`; `provedGone`;
  `defaultProbe()` gains `ciRunning: () => []`.
- `scripts/lib/fleet/lease-ci-marker.mjs` (create): constants, `readCiMarkers`, `classifyCiMarker`, `withCiMarkers`, snippet.
- `scripts/lib/fleet/lease.mjs` (modify): stage 2a' reading `probe.ciRunning`.
- `scripts/lib/fleet/lease-turns.mjs` (modify): `settleOffers` continuity reads `probe.ciRunning`.
- `scripts/lib/fleet/lease-run.mjs` (modify): marker-aware probe; `ci-running` retryable; one-time UNMEASURED log.
- `scripts/lib/fleet/lease-workgone.mjs` (modify): marker-aware probe.
- `scripts/lib/fleet/lease-cmd.mjs` (modify): marker-aware probe for every sub-command; status lines; the D6 guard on `run`.
- `tests/fleet-lease-ci-marker.test.mjs` (create).
- `skills/fleet/references/lease.md` (modify) + regenerated `.claude/skills/**`; `.skill-size-baseline.json` re-baseline.

### 7b. Implementation Phases

1. Model + reader + decision + settle (lease-model, lease-ci-marker, lease, lease-turns) with the decision tests.
2. Callers (lease-run, lease-cmd) with the round-trip and CLI tests.
3. Doc + `npm run skills:regenerate`.

Close-out: `npm run skills:regenerate`, `npm run skills:check`, `npm run skills:size:gate`, `npm run bundle:deps:check`,
then `npm test` (through `node scripts/fleet.mjs lease run --kind test`).

## Out of Scope (Future)

- **Listing cost of undeletable expired markers** (plan audit R3 M1). Every read `lstat`s every marker name under
  `lease.lock`. Files accumulate only when a job crashed AND the developer account cannot delete the runner account's file;
  `lstat` is tens of microseconds per entry, so even 1,000 such files add milliseconds to a decision. Revisit when
  `lease status` shows more than 100 ignored markers on a real machine: then an index or a runner-side sweep.

## 8. Risk & Trade-off Register

| Risk | Mitigation |
|---|---|
| A crashed job's marker blocks local work | keeper pid dead → ignored at once (same scope); beat stopped → 3 min; job's `FLEET_CI_MAX_MIN` / 6 h cap otherwise (Revision R) |
| The keeper outlives the job (runner did not reap it) | it exits ≤ 15 s after the remove step deletes the file, or at max age |
| A corrupt marker blocks local work | bounded by max age; `lease status` names the file and why |
| Runner under another account writes to a different home | doc: set `FLEET_MACHINE_DIR` for the runner (same rule as `machineDir`) |
| Older checkouts ignore markers | doc: re-sync every repo on the machine (same as #552) |
| A long local job already holding the slot overlaps CI | accepted: no preemption (Louis's constraint) |

## Audit trail

- Plan audit: GPT 3 rounds (R1 H5 M2, R2 H3 M1, R3 H2 M1; at the 3-round cap, one HIGH overruled as a misread, one MEDIUM
  deferred to Out of Scope); Gemini plan gate APPROVE.
- Revision R folded in the first adopting consumer's three requirements (placement, tight cancelled-job expiry, one pair
  per heavy job) before the code audit.
- Code audit: GPT 5 rounds, R5 PASS (H0 M2: the deferred listing cost and the overruled unobserved-interval case). GPT
  deliberation overruled the round-1 challenges (H3/M4 unobserved interval, H5 fail-open on an unlistable folder).
  Gemini final gate APPROVE, `--batch`, Code coverage FULL.
