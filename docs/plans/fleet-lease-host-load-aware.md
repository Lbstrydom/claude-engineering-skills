# Plan: a load-aware machine lease — measure the real host before granting heavy work
- **Date**: 2026-12-05
- **Status**: Complete (#600; installing the WSL host-load publisher is an operator step, §2.4)
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLI + library; docs)
- **Target domain(s)**: `fleet`
- **Depends on**: docs/plans/fleet-lease-ci-cross-repo-holdback.md, docs/plans/fleet-lease-ci-running-marker.md

Source: 2026-12-05 on the shared Windows machine (WCA items 1-3, approved by Louis the same day). The machine hit Win32 error
1455 (paging file too small), ran 140-180 node processes, and fs-walk tests timed out broadly, so most CI failures that day were
load, not code. `fleet lease status` showed the slot FREE at 100% CPU: the lease sees only its own slot table, while the 4
`wine-ci` runner jobs (in WSL) and sessions that never take the lease are invisible to it. Audit rounds started anyway and
burned provider spend timing out.

Out of scope: preemption (a live holder is never cut or refused a renewal); fixing the machine's memory configuration (a
system setting, Louis's call, §6); WCA's wiring inside wine's workflows and runner provisioning (WCA owns it; this ships the tool
and the runbook); GitHub-hosted CI (ruled out on cost).

## 1. Context Summary

All citations at `cd18296f` (main).

### What exists

- `decideAcquire` (`scripts/lib/fleet/lease.mjs:45`) decides every grant, pure over an injected probe. Fresh grants only
  (`!(cur && mine)`) pass stage 2a' (same-host CI markers, `probe.ciRunning`, refusal `ci-running`), 2a (`ciPrecedence`,
  `ci-waiting`), the turn rule and 2b priority. A refusal queues the repo as a waiter unless `queue: false`.
- `runUnderLease` (`scripts/lib/fleet/lease-run.mjs:224`) is the ONE "take the slot, run, release" implementation (`lease run`,
  `sync:pr`). It polls `decideAcquire` every ~30 s while `RETRYABLE` codes come back, bounded by `waitMin`; the job never runs
  after a refusal; a refused run exits 75 "did NOT run".
- `machineCpu` (`scripts/lib/fleet/lease-cpu.mjs:233`) samples whole-machine busy % from `os.cpus()` kernel counters.
  It is ADVISORY only: `cpuSaturationLine` prints a warning at 85% in `lease status` and after a `lease run` grant. Nothing refuses.
- Same-host CI already has two ways in: `lease run --ci --wait N` (needs the lease tooling in the CI clone) and the CI-running
  marker (a pasted node-built-ins step writing into `~/.claude-fleet/ci-running/`).
- Pre-push: CES's own `scripts/prepush-check.mjs` (sandbox `npm run check`) never consults the lease (`lease.mjs:6` says so).
  The consumer hook runs the code audit (`openai-audit.mjs`) under `prepush-step.mjs run` with a wall-clock budget (124 =
  refuse); `prepush-audit-gate.mjs` reads every non-zero audit exit as "did not run" and refuses the push.
- `openai-audit.mjs` exits 0 (ran), 1 (CLI error), 2 (bad args), 3 (INCOMPLETE). It is at its size ceiling
  (`.file-size-baseline.json`: 1321), so its change must be line-neutral.

### Measurements (2026-12-05, louis-desktop: i9-13900K, 32 logical CPUs, 98 GB RAM, commit limit 158.7 GB)

Scripts in the session scratchpad; summary in the coordinator's notes folder (`ces-load-aware-lease-measurements-2026-12-05.md`).
All `measured`.

| Control | Ground truth | Kernel busy (`os.cpus()`) | Process-attributed (Win32_Process CPU deltas) |
|---|---|---|---|
| 8 long-lived busy loops | +25% | +25.5, +28.4 | +12.7 |
| 16 lanes of 400 ms short-lived workers, CPU self-reported by each child | +49.7% | +45 to +55 | misses them (exited processes take their CPU with them) |
| 16 loops that exited before the second table read | +50% | 99.5 | +0 |

- Per-process accounting itself is exact (each loop: 9.1 s CPU in 9.3 s wall), but a process-table sample cannot see a process
  that exits inside the window — and test workers are exactly that. So the "kernel 89% vs process-attributed 18%" disagreement
  is the ATTRIBUTED figure under-reading churn, not a broken kernel counter. The kernel counter is the trustworthy one.
- Task Manager's `% Processor Utility` is frequency-scaled: it read 101.8 while `% Processor Time` read 65.6. Never use it as "busy".
- Commit: `\Memory\% Committed Bytes In Use` read 96.5% and `Win32_OperatingSystem.FreeVirtualMemory` gave 6.3-6.9 GB free of
  158.7 GB — two independent APIs agree. vmmemWSL alone holds 50.9 GB private (the WSL VM's 33 GB page cache counts as Windows
  commit), claude x47 24.9 GB, node x168 12.6 GB. 1455 is commit exhaustion, so commit headroom is a first-class signal.
- Cross-boundary: WSL load IS visible to Windows' kernel counter (8 WSL loops: +17..+36); a saturated Windows host is NOT visible
  inside the WSL VM (28 Windows loops at 100%: guest busy unchanged, steal 0, PSI cpu avg10 0.75).
- The `wine-ci` / `wine-ci-trusted` distros set `[interop] enabled=false` and `[automount] enabled=false` ("CI must not see
  Windows files or start Windows programs"). CI cannot read `~/.claude-fleet` or start PowerShell. Windows CAN write into a
  distro's filesystem through `\\wsl.localhost\<distro>\...` (tested on `Ubuntu`: tmp + rename lands as the distro's user).

## 2. Proposed Architecture

### 2.0 What this guarantees, and what it does not

- The heavy slot stays the ONE reservation: it is granted atomically under `lease.lock`, one heavy job at a time. Nothing here
  changes that.
- The host gate is **load shedding at admission**, not a capacity reservation. It stops a NEW heavy job (and a new audit, and a
  CI job that runs the gate) from STARTING into a host already measured saturated. Two starts that both read the same idle host
  can both go; the slot already serialises heavy session work, so the residual case is an audit or a CI job starting beside a
  just-granted heavy run. That is accepted: audits are network-bound, and CI in WSL has no channel back to the lease (§2.4).
- The kernel counter lags a job that has just started; the slot (not the CPU reading) is what serialises a second heavy
  session job, so no CPU-lag notice is promised.

### 2.1 One measurement library, dependency-free: `scripts/lib/host-load.mjs`

Imports node built-ins only. The CLI is `scripts/fleet-host-gate.mjs`, guarded by `isInvokedAsScript`
(`scripts/lib/cli-entry.mjs`, itself node-built-ins only), so the CI copy is a three-file closure
(`fleet-host-gate.mjs`, `lib/cli-entry.mjs`, `lib/host-load.mjs`) at their relative paths; a test asserts the closure
imports nothing else.

**Deadlines.** Every wait has ONE deadline (`now() + waitMin`). Each measurement is capped by what is left: the CPU sample is
`min(sampleMs, remaining)` and the PowerShell call `min(15 s, remaining)`, with a floor of ONE measurement of at least 1 s even at
`--wait 0` (zero-wait = measure once, decide). A sleep is `min(poll, remaining)`. Two modes:
- **One-shot** (`waitMin = 0`): exactly one assessment with its own budget (CPU sample `sampleMs`, PowerShell ≤ 15 s); its
  verdict decides: `ok`/`unmeasured` → proceed (unmeasured said), `busy` → `host-busy` at once.
- **Positive wait** (`waitMin` is a whole number ≥ 1, so the deadline is ≥ 60 s away and every measurement cap — ≤ 15 s — fits
  inside it): ANY result, the first included, that completes at or after the deadline ends the wait as `host-busy`, whatever
  its verdict. Before the deadline: `ok`/`unmeasured` → proceed; `busy` → sleep, re-measure.
- An **external deadline** (§2.3, `PREPUSH_STEP_DEADLINE_MS`) can only shorten a wait, never lengthen it. When what it leaves
  is shorter than one full measurement (`sampleMs` + the PowerShell cap), the caller runs the ONE-SHOT mode instead.

Verdict table (`assessHostLoad`), CPU part × memory part:

| CPU | Memory | Verdict | Text names |
|---|---|---|---|
| busy | any | busy | the CPU reading (and memory's, or that it was not measured) |
| any | busy | busy | the memory reading |
| ok | ok | ok | both readings |
| ok | unmeasured | ok | "memory NOT measured (reason)" |
| unmeasured | ok | ok | "CPU NOT measured (reason)" |
| unmeasured | unmeasured | unmeasured | both reasons |

A measured part decides; a part that failed is named and never counts as ok on its own.
A stop signal kills an in-flight PowerShell child and ends the wait (not run).

- `measureHostLoad({env, platform, cpus, sleep, readFile, execFile, now})` → `{at, source: 'local'|'pin', cpu, memory}`:
  - `cpu`: kernel busy % over `sampleMs` (default 3000) from `os.cpus()` — the method the controls above validate. `scope`:
    `'host'` on Windows, `'wsl-vm'` inside WSL (it then sees only the VM), `'host'` elsewhere.
  - `memory`: Windows → commit (`Win32_OperatingSystem` `TotalVirtualMemorySize`/`FreeVirtualMemory`, only those two since 2026-12-20, §7; one PowerShell call by
    ABSOLUTE path `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, 15 s timeout, run concurrently with the CPU
    sample); Linux → `/proc/meminfo` `MemAvailable` (`kind: 'available'`). Each part is `{measured:false, reason}` on any failure.
  - `FLEET_HOST_LOAD_PIN` (JSON `{cpuBusyPct, memFreeMb}`) pins a reading (`source: 'pin'`) — a test seam, like `FLEET_NOW`.
- `assessHostLoad(load, limits)` → `{verdict: 'ok'|'busy'|'unmeasured', reasons[], text}`. The ONE oracle for "saturated":
  busy when CPU ≥ `cpuMaxPct` OR free commit/available memory < `memMinFreeMb`. Decided on what was measured; a part not
  measured is named in `text`. Neither measured → `unmeasured`. Never `ok` for an unmeasured reading.
- `hostLimits(env)`: `FLEET_HOST_CPU_MAX_PCT` (default **90**), `FLEET_HOST_MEM_MIN_FREE_MB` (default **4096**),
  `FLEET_HOST_SAMPLE_MS` (default 3000). Invalid values throw (a typo never silently picks a default). `FLEET_HOST_LOAD=off`
  disables the gate and is SAID wherever it applies.
  - 90%, not 85: at 85 the existing warning fires; under normal multi-session work this box read 70-84% (`measured`), so 85
    would hold back routinely, while 90 over a 3 s window means nearly every logical CPU is busy. The warning keeps 85.
  - 4096 MB (`derived`): node processes average 75 MB private (12.6 GB / 168); a 32-worker suite plus its parent and tooling
    ≈ 3-4 GB. At today's 6.3-6.9 GB free commit, heavy work is still granted but is held back before the next suite can
    exhaust commit. Louis can tighten it with the variable.
- `waitForHostCapacity({waitMin, pollMs, measure, assess, sleep, now, log, signal})` → `{ok: true, assessment}` or
  `{ok: false, code: 'host-busy', assessment, waitedMs}`. Bounded; logs one line per poll naming the reading; `unmeasured`
  proceeds with a stated line ("host load UNMEASURED (…): not held back"). An expired wait is NEVER `ok`.
- Snapshot (cross-boundary, §2.4): `writeSnapshot(dir, load)` (tmp + rename, ≤4 KB, `{v:1, at, host, load}`) and
  `readSnapshot(file, now, maxAgeMs=120000)` (`lstat`, regular file, size-capped, schema-checked; stale/future/unreadable →
  `{measured:false, reason}` naming the snapshot's age).
- CLI `scripts/fleet-host-gate.mjs` (`--help` read-only, `--selfcheck-relocation`):
  - `check [--json]` — one reading + assessment; exit 0 ok/unmeasured, 75 busy.
  - `publish --to <dir>` — measure and write the snapshot (for a Windows scheduled task); prints the reading.
  - `gate --wait <min> [--snapshot <file>] [--require-host]` — the CI pre-job gate: busy if the LOCAL reading (the VM) OR a fresh
    snapshot (the host) is busy; waits bounded; on expiry prints `NOT RUN — machine busy: <reasons>` and exits **75**. A missing
    or stale snapshot is said with its age ("Windows-side load NOT measured: snapshot 7 min old"); with `--require-host`, host
    evidence means a FRESH snapshot whose host CPU AND host memory parts are BOTH measured. Anything less (missing, stale, or a
    fresh snapshot with a failed part) is unknown capacity, treated as busy (waits at most 5 minutes while nothing is busy, §7, then 75 "could not be measured"), so
    a dead or degraded publisher cannot silently remove protection.
    Without it the gate is fail-open BY DECLARATION, and says so on every run.

`lease-cpu.mjs`'s `machineCpu` delegates its sampling to `host-load.mjs` (one implementation of the kernel-busy math); its
signature, pins (`FLEET_CPU_BUSY_PCT`, `FLEET_CPU_SAMPLE_MS`) and warning are unchanged.

### 2.2 The lease refuses fresh heavy grants on a saturated host

- `decideAcquire` gains stage 2a'' (before 2a'): for a FRESH grant only (renewals untouched, so nothing live is preempted),
  `probe.hostBusy` (an assessment with `verdict: 'busy'`) → `waitRefusal('host-busy', text)`. It applies to CI runs too (a CI job
  starting into a saturated host is the failure being fixed). The repo stays queued, so turn order is preserved: `settleOffers` treats a busy host like an honoured CI marker (the head
  waiter's offer clock does not run while it could not be granted for host load), so a saturated host never lapses the head
  waiter to the back of the queue (Gemini G1).
- Both production callers of `decideAcquire` — `runUnderLease` (`lease-run.mjs:332`) and the one-shot `lease acquire`
  (`lease-cmd.mjs:325`) — get the reading from ONE helper, `hostBusyFor(gate, {deadline, signal})`, called BEFORE the lease
  transaction (a measurement never runs while `lease.lock` is held). Renewals (`--token` of the live holder) skip it.
- `runUnderLease` gains `hostGate` (`() => Promise<assessment>|null`). Before EACH acquire attempt it measures (raced against a
  stop signal, capped by the remaining wait) and passes `{...probe, hostBusy}` into the decision; `host-busy` joins `RETRYABLE`, so a run with `--wait`
  waits and re-measures every poll, and one with `--wait 0` exits 75 at once. Re-entry (a nested run inside a live lease) does
  not measure. Default `hostGate`: `hostGateFromEnv(process.env)` — every caller (`lease run`, `sync:pr`, pre-push) gets it.
- `lease run` prints the reading behind a refusal; `lease status` adds one `host load:` line (the assessment text). The
  `onGranted` warning stays.

### 2.3 Audits and pre-push wait instead of starting into a saturated box

- `openai-audit.mjs` `main()`: first action after argument parsing, `await auditHostGate()` (in a new small module, so the
  ceiling file changes line-neutrally): `waitForHostCapacity` with `AUDIT_HOST_WAIT_MIN` (default 15). Audits take NO slot:
  they are network-bound, and serialising 10-30 min audits on the one heavy slot would block every repo's tests. On expiry:
  `NOT RUN — machine busy (…)`, no output envelope, no provider call, **exit 75**. `prepush-audit-gate.mjs`'s cause table names
  75 ("did NOT run: the machine was busy") — it already refuses every non-zero exit.
- Nested budgets: the consumer hook runs the audit under `prepush-step.mjs run --budget-sec N`. `runStep` exports
  `PREPUSH_STEP_DEADLINE_MS` (epoch ms = start + budget − 60 s reserve for cleanup and reporting) to the step's environment, and
  the audit gate then decides on ONE reading and never waits (code audit R1 H4): the step budget was sized for the audit itself,
  so a wait would eat the time it needs and a late start would be killed mid-spend as 124. A busy host ends the step at once
  with exit 75 and its diagnosis. The managed hook template is unchanged (the variable rides the step's environment).
- `prepush-check.mjs` (CES's sandbox pre-push) runs its sandbox build + `check` under `runUnderLease` (`kind: 'gate'`,
  identity `prepush:<branch>`, `waitMin` from `AUDIT_PREPUSH_LEASE_WAIT_MIN`, default 20, `endTurn: true`) — so it takes the
  heavy slot AND the host gate. An inherited `FLEET_LEASE_RUN_TOKEN` (a push inside `lease run`) passes through. Not granted
  → `✗ pre-push NOT RUN — machine busy|slot held (…)`, push refused, exit 1 (the hook's refusal), never a pass. A lease that
  cannot be USED (`lease-error`: unreadable, newer version, contention) is said, and the SAME bounded host gate
  (`waitForHostCapacity`) runs directly before the check starts: busy past the wait → NOT RUN, exit 1; unmeasured or
  `FLEET_HOST_LOAD=off` → said, and the check runs (the lease is cooperative; an unusable file must not block every push).
  `main()` becomes async and exits through `finishAndExit`.
- Consumer pre-push (wine): its own heavy suite lives in `.githooks/pre-push.local` (WCA's). The runbook tells WCA to wrap it in
  `fleet lease run --wait N --` — now load-aware. The managed hook template is NOT changed.

### 2.4 Same-host CI in WSL (item 2)

Measured constraint: CI can neither read the lease file nor sense host load. So:
- **CI load → sessions** needs nothing new: the VM's CPU and memory are in Windows' kernel counters and commit (vmmemWSL),
  so §2.2 holds back session grants while CI saturates the box.
- **Host load → CI**: `fleet-host-gate.mjs publish --to \\wsl.localhost\wine-ci\var\lib\fleet-host` from a Windows scheduled
  task every minute (and the same for `wine-ci-trusted`), and in each runner a job-started hook
  (`ACTIONS_RUNNER_HOOK_JOB_STARTED`) or first workflow step: `node /opt/wine-ci/bin/fleet-host-gate.mjs gate --wait 30
  --require-host --snapshot /var/lib/fleet-host/host-load.json`. Freshness: a 1-minute publisher and a 2-minute bound tolerate
  one missed publish. Publisher health is visible: every gate run prints the snapshot's age, and the runbook's install check
  is `fleet-host-gate.mjs gate --wait 0 --require-host --snapshot /var/lib/fleet-host/host-load.json` inside the distro — the
  SAME path as the runner command (there is no default path); it must print a fresh, fully measured host reading, and exits 75
  when the snapshot is missing. Load that rises
  between two snapshots is not seen until the next one — sampling cannot do better, and the runbook says so.
  Four runners reading one idle snapshot can start together (§2.0); WCA's runner count and the slot-free check are the bound. Exit 75 fails the job as "not run, machine busy" (a re-run is the remedy, never
  `neutral`/`skipped`). The CI distro gains no access to Windows: it reads a file Windows wrote into its own filesystem.
  Installing the scheduled task and copying the file are Louis/WCA steps (system and runner configuration).
- Runbook: a `The host gate` section in `skills/fleet/references/lease-run.md` (`SKILL.md` and `lease.md` sit at the 12K skill-size cap).

## 3. Sustainability Notes
- Thresholds are env-configurable and validated; the measured basis is in this plan and the reference.
- A future signal (disk queue, GPU) joins `assessHostLoad`, the one oracle; no caller re-decides "busy".
- Retirement predicate for the default 4096 MB: revisit when the WSL memory fix (§6) lands and a full wine suite's commit is
  measured directly.

## 4. File-Level Plan
| File | Change |
|---|---|
| `scripts/lib/host-load.mjs` (new, shared-lib: no fleet imports), `scripts/fleet-host-gate.mjs` (new CLI) | §2.1, dependency-free |
| `scripts/lib/fleet/lease-host.mjs` (new), `scripts/lib/fleet/prepush-lease.mjs` (new) | §2.2 host gate for decisions; §2.3 pre-push under the lease |
| `scripts/lib/fleet/lease-cpu.mjs` | `machineCpu` delegates sampling |
| `scripts/lib/fleet/lease.mjs` | stage 2a'' `host-busy` |
| `scripts/lib/fleet/lease-run.mjs` | `hostGate`, `host-busy` retryable |
| `scripts/lib/fleet/lease-cmd.mjs` | refusal text, `lease status` line |
| `scripts/lib/audit-host-gate.mjs` (new) + `scripts/openai-audit.mjs` | §2.3, line-neutral |
| `scripts/lib/prepush-audit-gate.mjs` | exit 75 cause |
| `scripts/lib/prepush-step.mjs` | `runStep` exports `PREPUSH_STEP_DEADLINE_MS` |
| `scripts/prepush-check.mjs` | §2.3 under the lease |
| `tests/helpers/fleet-repo.mjs`, `scripts/run-tests.mjs` | pin an idle host for the suite (`FLEET_HOST_LOAD_PIN`) unless a test sets its own |
| `tests/fleet-host-load.test.mjs` (new) | §5 |
| `skills/fleet/references/lease-run.md` | runbook section §The host gate |

## 5. Testing Strategy
- **Positive controls (required)**: CLI `lease run --wait 0` with a pinned SATURATED host → exit 75, `REFUSED (host-busy)`, the
  command did NOT run; the same with a pinned IDLE host → the command runs. In-process `runUnderLease` with an injected
  `hostGate` returning busy, busy, ok and an injected clock/sleep → waits two polls, then runs; all busy past the deadline → not
  run, `host-busy`. `fleet-host-gate.mjs gate` with a busy snapshot → exit 75 `NOT RUN — machine busy`; fresh idle snapshot → 0;
  stale snapshot → proceeds and says Windows-side load is NOT measured; stale + `--require-host` → 75.
- One-shot `lease acquire` with a pinned busy host → refused `host-busy`; the holder's `--token` renewal → granted.
- Deadline: a measurement that would outlast the remaining wait is capped; a hung PowerShell child is killed at its cap; after
  a busy reading, a late `ok` and a late `unmeasured` both end as `host-busy`; zero-wait takes exactly one assessment.
- `assessHostLoad`: the verdict table, row by row (table-driven, CPU and memory failures each).
- Nested budget: `runStep` exports `PREPUSH_STEP_DEADLINE_MS`; the audit gate with a busy host and a deadline shorter than
  `AUDIT_HOST_WAIT_MIN` returns 75 before the deadline.
- `--require-host`: fresh snapshot with CPU failed, with memory failed, with both failed → waits then 75.
- `prepush-check` decision: not granted → exit 1 NOT RUN; lease-error + busy host → exit 1 NOT RUN; lease-error + unmeasured
  or gate off → runs, said.
- The CI copy closure: `fleet-host-gate.mjs` → `lib/cli-entry.mjs`, `lib/host-load.mjs` import only `node:` specifiers.
- `assessHostLoad`: thresholds at the boundary, unmeasured never `ok`, partial measurement named.
- `decideAcquire`: `host-busy` refuses a fresh grant and queues; a renewal by the holder is NOT refused; a CI request is refused.
- Measurement math with synthetic `os.cpus()` counters; Windows commit parse; `/proc/meminfo` parse; PowerShell failure → unmeasured.
- `waitForHostCapacity`: busy,busy,ok → ok after 2 polls; all busy past the deadline → `ok:false`; a stop signal ends it.
- `openai-audit.mjs` with a pinned busy host and `AUDIT_HOST_WAIT_MIN=0` → exit 75, `NOT RUN`, no envelope written.
- `prepush-check.mjs` decision helper: not-granted → refusal text and exit 1, never 0.
- Dependency-freeness: `host-load.mjs` imports only `node:` specifiers (asserted from its source).

## Out of Scope (Future)
- Measuring a full wine suite's PEAK incremental commit (audit R1 H5) to replace the derived 4096 MB default: it needs a heavy
  run on the shared box during wine's alpha week. Independent: the mechanism takes the threshold from the environment and
  prints the reading on every refusal, so the number can change without a code change.
- A capacity RESERVATION across sessions, audits and isolated CI (audit R1 H1): needs a channel from the CI VM back to the
  lease, which WCA's isolation forbids today.

## Audit trail
- R1 (GPT): SIGNIFICANT_GAPS H:5 M:2 → accepted 6 (H2, H3, H4, M1, M2 fixed; H1 narrowed to an honest guarantee, §2.0),
  H5 deferred above. Acceptance 6/7.
- R2 (GPT): NEEDS_REVISION H:3 M:1 → all 4 accepted and fixed (required-host evidence = both parts measured; host gate on the
  pre-push lease-error path; one deadline state machine; install check names the snapshot path).
- R3 (GPT, round cap): NEEDS_REVISION H:2 M:1 → all 3 accepted and fixed (one-shot vs positive-wait semantics; the audit
  gate honours the pre-push step's deadline; a full verdict table). Stopped at the 3-round default; acceptance 100% each round
  after R1, findings shrinking (7 → 4 → 3) and now implementation-detail in character.

- Gemini final gate R1: CONCERNS, gateDisposition approve_with_debt (0 blocking, 3 debt) - all three folded in: G1 offer
  clock paused while host-busy (§2.2), G2 the CPU-lag notice promise removed (§2.0), G3 a short external deadline runs the
  one-shot mode (§2.1). Plan gate closed.

## 6. For Louis (not done here)
Commit is at ~96% with vmmemWSL holding 50.9 GB (the WSL VM's page cache). `.wslconfig` `autoMemoryReclaim` and/or a `memory=`
cap would return most of it. That is a system setting and yours to decide.

## 7. Correction 2026-12-20: the memory query, and a host that cannot be measured

**What happened.** Wine's CI jobs sat in "Set up runner" until their time limits. On that machine `Get-CimInstance
Win32_OperatingSystem` took 37, 23, 20, 18 and 19.5 s (`measured`, five tries in two sessions), past the 15 s cap, so every
snapshot had an unmeasured memory part and `--require-host` held every job. That the stalled jobs waited on this is `derived`: their
own logs were not available. The slow part is the process count: `SELECT NumberOfProcesses` alone took 25.6 s and `SELECT
FreeVirtualMemory` alone 28 ms (`measured` by the wine session). Why counting is slow is not known.

**Change 1: ask for the two figures only.** A query naming `TotalVirtualMemorySize` and `FreeVirtualMemory` took 1.0-1.3 s in six tries
(`measured`, same machine, while the whole class took about 20 s). A direct `GetPerformanceInfo` call was built first and was equally fast
(1.1-1.4 s), but it compiles C# on every reading for no gain. Raising the cap was rejected: it keeps the cost that failed.

**Change 2: "could not measure" ends early.** With `--require-host`, when nothing measured is busy and the host reading has been missing,
stale or incomplete for 5 unbroken minutes, the gate ends with 75 and `NOT RUN after N s - the host's load could not be measured for the last M s`,
naming the part and its reason; a busy stretch before that counts in N, never in M. It never admits the job. A busy reading starts the 5 minutes again, and a busy host is still waited for in
full. Five minutes is about ten requests to a publisher asked every 30 s.

| Proof | Pass condition |
|---|---|
| The query names only the two properties | Asserted on the script that is run |
| The real query works on Windows | Free commit is positive and not above the limit; the limit is at least about the RAM |
| Memory never measured, or no snapshot | 75 at 5 minutes, the message names the cause and does not say "busy" |
| Busy host with memory unmeasured | Waits all 30 minutes, "machine busy" |
| Busy for 29 minutes, then unmeasured | 75 at 30 minutes, "not measured" for the last 60 s only |
| A busy reading in between; a recovery in time | The 5 minutes restart; the job is admitted |

**Rollout.** The publisher on Windows runs the synced copy, so change 1 works in a consumer after a sync. The gate inside a CI distro is an
installed copy of three files with pinned hashes: change 2 needs that copy reinstalled.
