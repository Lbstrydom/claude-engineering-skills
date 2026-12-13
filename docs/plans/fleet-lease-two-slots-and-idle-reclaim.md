# Plan: Fleet machine lease uses the machine — a second load-admitted heavy slot, and reclaiming an idle one
- **Date**: 2026-12-13
- **Status**: Approved
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM, `scripts/lib/fleet/`); stack `js-ts`
- **Target domain(s)**: `fleet`
- **Approval**: Louis approved both changes and raising the cap to 2 (2026-12-13, relayed by the CES coordinator, his words:
  "Yes absolutely and get that worker to take priority if needed since it affects everything else").

## 1. Context Summary

### The problem, measured

Box: i9-13900K, 24 cores / 32 threads, 96 GB RAM. One heavy slot is shared by four repos (CES, wine-cellar-app, ai-organiser,
storyline) through `~/.claude-fleet/lease.json`.

| Figure | Value | Label | Command |
|---|---|---|---|
| CPU while the slot was HELD, holder tree at 0 CPU | 51-52% busy, 38 GB RAM free | measured (coordinator, 11:23Z) | `node scripts/fleet.mjs lease status` |
| WCA queued for the slot | since 10:50Z, 57 refusals at 11:23Z, 74 at 11:35Z, wants 90 min | measured | `lease status` |
| CPU, no heavy holder | n=49 5-s samples: p50 19.0%, p90 24.8%, max 33.3% | measured 11:27-11:35Z | scratchpad `cpulog.mjs` (kernel busy, `os.cpus()`, 5 s windows) |
| CPU, one AIO gate holding | n=13: p50 50.2%, p90 87.8%, max 94.0% | measured 11:30-11:33Z | same log, rows whose `heavy.repo` is ai-organiser |
| Free commit | 36.0 GB of 139.7 GB | measured 11:26Z | `lease status` host line |
| Heavy wine suite commit | ~10 GB | measured 2026-12-05 | notes `ces-load-aware-lease-measurements-2026-12-05.md` |

What the journal shows (`node scripts/fleet.mjs lease log`, 2026-12-13): CES's pre-push held the one slot 09:18Z-11:18Z (a
120-minute one-shot grant, taken over at expiry); AIO, waiting since 09:20Z, got it at 11:18Z and its turn runs to 12:18Z; WCA,
waiting since 10:50Z, is refused every 30 s because AIO's turn is between jobs (re-acquiring inside each 10-minute gap). The box
sat at ~19% for much of that wait. **Two runs at once is the capacity the box has; one slot is the bottleneck.**

### Code Trace (all at `284afc65`)

- One record: `LeaseSchema` `scripts/lib/fleet/lease-model.mjs:237 (284afc65)` — `heavy: HeavySchema.nullable()`, top level
  `.passthrough()`; `schemaVersion: z.literal(1)`; `readLease` returns `newer-version` (read-only, every op refused) for a higher
  version `lease-model.mjs:280`.
- Every decision reads `lease.heavy` only: `decideAcquire` `scripts/lib/fleet/lease.mjs:45` → `settleQueue`
  `scripts/lib/fleet/lease-turns.mjs:205` → `admissionCheck` `lease-model.mjs:607` (`held` when another identity holds) →
  host-busy stage `lease.mjs:103` (`hostBusyOf(probe)`) → CI-marker stage `lease.mjs:111` → `ciPrecedence` `lease-turns.mjs:226` →
  `turnRule` `lease-turns.mjs:186` (the incumbent-turn clause `lease-turns.mjs:193` is what refuses WCA today).
- Holder operations, each `lease.heavy`-only: `decideReentry` `lease.mjs:240`, `decideAttach` `lease.mjs:275`, `decideRelease`
  `lease.mjs:289`, `decideReleaseToCiWindow` `lease.mjs:338`, `decideHeartbeat` `lease.mjs:776`.
- Turn bookkeeping reads `lease.heavy`: `settleTurn` `lease-turns.mjs:111`, `endTurnWorkGone` `lease-turns.mjs:69`.
- Host measured BEFORE the transaction and attached only when busy: `withHostBusy` `scripts/lib/fleet/lease-host.mjs:36`;
  limits `HOST_LIMIT_DEFAULTS` `scripts/lib/host-load.mjs:35` (90% CPU, 4096 MB commit).
- Heartbeat: `runUnderLease` `scripts/lib/fleet/lease-run.mjs:396` beats every minute with the job TREE's CPU and process set
  (`lease-cpu.mjs`); `decideHeartbeat` keeps `beat.cpuMovedAt` (last beat where CPU grew or the process set changed) and stops
  renewing after `LIMITS.treeIdleMs` (30 min) idle `lease-model.mjs:105`. A refused beat: `heartbeat stopped: <reason>`, the job
  keeps running `lease-run.mjs:406`; a refused release: `release FAILED ...`, the job's outcome unchanged `lease-run.mjs:443`.
- Status/verdict: `summarise` `lease.mjs:681`, `heavyLine`, `renderStatus` `lease.mjs:845`, `heavyStartVerdict`
  `scripts/lib/fleet/lease-verdict.mjs:18`.
- Machine config precedent: `decideTurnConfig` `lease.mjs:537` + `lease turn` in `scripts/lib/fleet/lease-cmd.mjs`.

**Consumers today**: wine-cellar-app, ai-organiser and storyline all carry the same synced `lease-model.mjs` (sha1 `5612daad`),
which is CES `284afc65`'s file plus the upstream-owned banner (diffed: banner only). So "the old client" is exactly `284afc65`.

### Neighbourhood considered

`get-neighbourhood` (coverage verified): `decideAcquire` `precedent` (`above-floor-cluster`) — **extended, not duplicated**: slot 2
and reclaim are new stages inside the one acquire decision, so there stays one admission policy. `admissionCheck`,
`classifyHeavy`, `heavyStartVerdict`, `decideHeartbeat` `review` — extended in place.

### Prior decisions this plan changes, deliberately

- **"One heavy slot"** (rule 14, `fleet-machine-lease.md`): raised to 2 by Louis.
- **"A stuck slot is shown to a PERSON, never taken automatically"** (`fleet-lease-idle.test.mjs`, consumer reports 2026-11-15):
  reclaim reverses it for a *measured* idle tree, with a waiter present. The reason that rule existed — a launcher pid's flat CPU
  nearly got a live 2-hour suite forced — is answered by measuring the whole TREE and its process set (already the heartbeat's
  input), never a pid alone; an unmeasured tree is never idle.
- Kept as they are: the CI-running marker (`fleet-lease-ci-running-marker.md`: storyline lost 7 CI runs to local load) holds back
  every fresh grant to EITHER slot; CI precedence; the host-busy gate (90%); waiter order and fairness; peak-hour display; fail-open
  on an unmeasured signal for slot 1.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant R as lease run / acquire
  participant H as host gate (lease-host)
  participant D as decideAcquire (lease.mjs)
  participant S as lease-slots.mjs
  participant F as lease.json
  R->>H: measure CPU + free commit (outside the lock)
  H-->>R: assessment (busy? room for a 2nd run?)
  R->>D: transactLease(decide, probe{hostBusy, hostRoom})
  D->>S: normalizeSlots (primary first)
  D->>D: settleQueue, windows, slot 1 rules
  alt slot 1 held by another repo
    D->>S: secondSlotAdmissible(heavySlots, hostRoom, repo differs)
    D->>D: CI marker, CI precedence, queue order (no incumbent-turn clause)
  else both held
    D->>S: reclaimable(record idle >= RECLAIM_IDLE_MS, runner beating)
    D->>D: decide again on the projection without it
  end
  D->>F: write heavy / heavy2 (+ journal, events taken-over)
```

### D1. On-disk: one additive key per change, `schemaVersion` stays 1 (#18 backward compat)

- `heavy2: HeavySchema.nullable().optional()` — the second holder record, same shape as `heavy`.
- `launchedAt` (optional, on a holder record; `HeavySchema` is `.passthrough()`, so old clients keep it) — when the workload
  started (D3 4a).
- `dormant: DormantSchema[]` (optional, at most `LIMITS.maxDormant` = 4) — reclaimed runs whose jobs may still run (D4).
- `heavySlots: 1 | 2` (optional, absent = 1) — machine config, like `turnMin`. **ONE switch for both changes: new clients grant
  slot 2 AND reclaim only when `heavySlots === 2`.** With it absent a new client behaves exactly as today (and never writes
  `heavy2` or `dormant`). The coordinator sets it after every consumer is re-synced (rollout §D8).
- New journal entries only (`kind` is a free string there, so old readers tolerate them); **no new `events` kind** — old clients
  parse `events[].kind` as an enum, so a new kind would make the whole file read `unreadable` to them. Reclaim records the
  existing `taken-over` event kind.

Why not `schemaVersion: 2`: an old client reads a newer version as `newer-version` and refuses EVERY operation, release and
heartbeat included (`lease-cmd.mjs:508`, `lease-run.mjs:146`): a run started by an old client could not release, and its heartbeat
would stop. That is not "fewer runs", it is a broken slot until expiry.

Why the `heavySlots` switch rather than "on at merge": with it absent, a new client writes exactly what an old one would (no
`heavy2` ever), so the window in which old and new clients share the file carries no new state at all. Slot 2 is turned on only
once every consumer runs the new code (#16 graceful degradation, #18).

### D2. Slot invariants (new clients) — `scripts/lib/fleet/lease-slots.mjs`

- **N1 primary first**: `heavy` null and `heavy2` set → `heavy2` moves into `heavy`. Applied by `normalizeSlots` at the start of
  every mutating decision (beside `settleQueue`, which keeps its "never touches the slot" contract) and before every write. An old
  client therefore sees the single holder whenever there is one.
- **N2 one slot per repo**: a slot-2 grant requires a repo other than `heavy`'s. A repo cannot occupy both, so a repo with the turn
  cannot double its share.
- **N3 at most two slot records**: only new clients write `heavy2` and `dormant`; old clients only ever write `heavy`. Capacity counts live slot records plus AWAKE dormant runs (D4).
- **Holder lookup**: `slotOf(lease, identity)` → `'heavy' | 'heavy2' | null`; reentry, attach, release, release-to-CI-window and
  heartbeat find the caller's record in either slot and write back to that slot (`withSlot`). One accessor owns the read (#5).

### D3. Slot 2: admitted only with measured headroom (#4, #16)

A fresh grant goes to slot 2 when ALL hold:
1. `heavySlots === 2`;
2. `heavy` is live-held by **another repo** (expired-pid-dead is today's takeover of slot 1, unchanged);
3. `heavy2` is free (or expired with its pid proved dead: the same `classifyHeavy` evidence rule);
4. **host room measured**: kernel CPU busy `< SECOND_SLOT.cpuMaxPct` AND free commit `>= SECOND_SLOT.memMinFreeMb`. Unmeasured,
   or the gate off (`FLEET_HOST_LOAD=off`) → no slot 2. Slot 1 keeps failing OPEN on an unmeasured host; slot 2 fails CLOSED,
   because it is extra capacity and granting it unmeasured is exactly "more runs".
4a. **the reading is fresh and post-dates every active run's launch** (audit R1 H2, R2 H2/H3): the assessment carries
   `measuredAt` (end of its sample window), and inside the transaction slot 2 is granted only when BOTH
   `now - measuredAt <= SECOND_SLOT.maxReadingAgeMs` (20 s: the 3 s sample plus at most `transactLease`'s 10 s lock wait, with
   margin) AND `measuredAt >= max(launchedAt of every active record, awakeAt of every awake dormant run) + SECOND_SLOT.settleMs`.
   `launchedAt` is a new optional record field, the moment the WORKLOAD started, never the grant (audit R3 H2): no grant sets it.
   `runUnderLease` writes it (`decideLaunched`, token-fenced, one transaction) immediately before it invokes `job()`
   (`lease-run.mjs:418`) — after `onGranted`, so any pause between grant and launch is inside the bound — and `decideAttach`
   refreshes it when the job's child pid is attached (`lease run` attaches on the child's `spawn` event); a one-shot holder sets it
   when it runs `lease attach --pid` (participant rule 4b: start the run, then attach). CES's pre-push runs through
   `runUnderLease`, so it is covered. `host-stale` and `holder-unmeasured` join `RETRYABLE` in `runUnderLease` and the one-shot
   CLI's queued (exit 3) refusals, like `host-busy`, so a waiter keeps polling with a new reading each time (tested). A record WITHOUT `launchedAt` (a one-shot holder that never attached, or any record an old client wrote) gives no
   bound on when its load starts, so slot 2 beside it is refused (`holder-unmeasured`, queued): the fail-closed direction. Two contenders that both measured an idle box before either
   took the lock: the first takes slot 1, the second's reading predates that start and is refused slot 2 (`host-stale`, queued);
   its next poll measures the box WITH the first run in it. `settleMs: 120 s` (`derived`): the AIO gate went 32% → 50% → 90%
   within its first ~30 s (log 11:31:24-11:31:55Z), so two minutes covers the ramp with margin. A renewal keeps `startedAt`, so
   it does not reset this; a rotation or new holder does.
5. **capacity**: active runs = live slot records + awake dormant runs (D4) must be `< heavySlots` for any fresh grant.
6. every existing fresh-grant stage still applies: windows, host-busy (90%), the CI marker, CI precedence, priority inside a repo;
7. **queue order**: `turnRule(..., { secondSlot: true })` — the head of the queue (or a backfill when every earlier waiter cannot
   go) — WITHOUT the incumbent-turn clause, which exists to keep slot 1 with the repo whose turn it is; slot 2 is not that slot.

A slot-2 grant serves the repo's wait, never starts, ends or extends a turn (basis `second-slot`, like `gap` and `ci`), and is not
subject to the in-turn cap (it has no turn). Its renewals are always the same job (no turn rule).

**Thresholds** (in `lease-model.mjs` `SECOND_SLOT`, each labelled `derived` with its basis in the comment):
- `cpuMaxPct: 60` — background with no holder p90 24.8%; one gate's median increment is 50.2 − 19.0 = +31.2 points, so a reading
  of ~50-56% is one heavy run in a typical phase plus background (admit), while one run's heavy phases read 84-94% (refuse).
  Two runs therefore start only in the half of a run's life when it leaves the cores idle; the 90% gate still holds back every
  further grant.
- `memMinFreeMb: 14336` — the slot-1 floor 4096 MB plus one heavy suite's commit, ~10 GB (measured 2026-12-05): a second run must
  not take commit below the floor the first run is gated on.

Overridable like the slot-1 limits (`FLEET_HOST_SLOT2_CPU_MAX_PCT`, `FLEET_HOST_SLOT2_MEM_MIN_FREE_MB`, whole numbers, a typo
throws `HostLoadConfigError`), so the numbers can move with data without a release.

The assessment rides on the probe: `withHostBusy` becomes `withHost(probe, assessment)` attaching `hostBusy` (unchanged meaning)
and `hostRoom` (`{verdict: 'room'|'no-room'|'unmeasured', reasons}`). Settle-only paths have no `hostRoom`, so for them slot 2 is
invisible — `wouldFit` and offers never count a slot they could not grant.

### D4. Reclaim an idle holder (preempt, then account for the job; #11, #15)

Idle cannot be PROVED: a job may wait on a lock, disk or the network and resume (audit H4). So the design does not rest on the
idle test being right; it makes a wrong reclaim safe. Reclaim takes the SLOT from an idle run; the run's job keeps being
counted, by its own heartbeats, the moment it shows activity again.

**Reclaimable** (all of, at `now`, with `heavySlots === 2`):
- the record carries a heartbeat written by THIS version (`beat.reclaimAware === true`; an older runner never writes it, so an
  old client's run is never reclaimed — it cannot report activity after a reclaim);
- the runner is alive: last beat within `3 × heartbeatMs` (a stale heartbeat is a crash: expiry + pid evidence handle it);
- its `pid` is recorded in THIS process scope, so whether the job is gone can later be PROVED (`provedGone`) — a dormant entry
  must never be dropped on anything weaker;
- the sampling is healthy: `beat.sampledAt` within `3 × heartbeatMs` — a run whose tree sampling has been failing is not
  measured, so not idle (the idle clock already stops at the last successful sample, `treeIdleMs`, `lease.mjs:760`);
- `treeIdleMs(record, now) >= LIMITS.reclaimIdleMs` — no CPU growth and no process-set change across that many minute beats;
- the requester is a different repo, and is granted under the normal rules on the PROJECTION without that record (its repo's
  turn ended, reason `idle-reclaim`);
- `dormant` has room (`< maxDormant`); full → no reclaim (fail closed).

Decision order for a fresh grant: free slot 1 → slot 2 (D3) → reclaim. Reclaim decides again on the NORMALISED projection
(audit R3 H3): the idle record is removed, `normalizeSlots` runs (N1), and the replacement takes whatever the projection
implies — if another run remains, the replacement is a SECOND-slot grant and needs D3's headroom, freshness and settle rules
(the idle holder adds no CPU, so the reading is real); only when no other run remains is it a first-slot grant.

**Preempt, then account (audit H1).** The record leaves its slot and moves to `dormant` WHOLE (every holder field — holder, repoKey, repo, kind,
note, scope, pid, token, startedAt, expiresAt, launchedAt, beat — plus `reclaimedAt`), so it can become a slot record again
unchanged. On `resumed` it re-enters the slot with `launchedAt = awakeAt` (its load restarted then) and `expiresAt` renewed
as a heartbeat would. Its runner keeps beating — now to its dormant entry, found by token:
- while its tree stays idle, a dormant run counts for nothing;
- the first beat that sees activity (CPU growth or a process-set change since `reclaimedAt`) marks it `awakeAt`. An **awake
  dormant run counts as an active run** for every fresh grant (D3 rule 5: live records + awake dormant `< heavySlots`), so no new
  run starts while it pushes the machine over the cap, and it is in the slot-2 settle rule (4a);
- when a slot is free, an awake dormant run's beat takes it back (`acquired`, mode `resumed`) ahead of the queue — it is running
  already, so giving the slot to anyone else would make one more run, not fewer. **N2 wins** (audit R2 M1): if its repo holds the
  other slot, it stays dormant, awake and counted, and takes a slot only once that is no longer so;
- removal fails closed (audit R2 H1, R3 H1). The recorded pid is the attached workload ROOT (`lease run` attaches the child it
  spawned: `lease-cmd.mjs:205` → `lease-spawn.mjs:154` → `decideAttach`), but a dead root does not prove its descendants stopped.
  So an entry leaves `dormant` only by (a) its runner's own release, (b) a person's `lease release --force --reason` naming it, or
  (c) its root pid proved dead in this scope (`provedGone`) WHILE the entry is still idle — an idle entry counts for nothing, so
  dropping it cannot under-count. An AWAKE entry is never dropped automatically: with its root dead it stays counted, and status
  names it with the force command. A dormant run whose heartbeat has gone stale (a crashed runner, a frozen beat) is not proof
  its job stopped — `lease run` lets a job continue after a failed beat — so it counts as AWAKE;

So the lease never STARTS a run that would make more than `heavySlots` measured-active runs. The one excess it cannot prevent is a
wrongly reclaimed job that wakes while both slots are busy: that is at most one extra run per wrong reclaim, it is visible in
status, it blocks every new start until the count is back under the cap, and it re-takes the first slot that frees. Repeated
reclaims cannot pile up silently: `dormant` is capped at 4 and an awake entry stops new grants.

**How the idle holder learns**: the reclaiming write appends journal `acquired` with `mode: 'reclaimed'` and
`reclaimed: {holder, repoKey, repo, startedAt, idleMin}`, plus the existing `taken-over` event. The runner's next beat gets
`{ok: true, dormant: true}` and `lease run` logs once: `the slot was RECLAIMED by <repo> after <N> min with no CPU in this job's
process tree; the job keeps running and is still counted - it takes a slot back as soon as one is free`. Its release removes the
dormant entry and returns ok, never `release FAILED`.

**`reclaimIdleMs: 10 min`** (`derived`; §M confirms or replaces it before merge): beats come every minute and count CPU growth or
a change in the tree's process set; a test suite or gate spawns and reaps workers continuously; the slot-taking runs are local
CPU/IO jobs (participant rule 4b: API-bound audits never take the slot), so no LLM call sits inside a lease run; the longest
legitimate quiet stretch inside one is a network call (git fetch, npm, gh), which ends or times out well under 10 minutes and
usually changes the process set. 10 min is a third of `treeIdleMs` (30), which keeps its meaning (stop renewing).

Holders that cannot be measured are never reclaimed: one-shot `acquire` holders (no heartbeat) stay bounded by their `--for`,
CES's pre-push (synchronous, no heartbeat; 120-min grant) likewise. That is the fail-closed direction.

### D5. Status and the verdict

- `summarise` returns `holder`, `holder2`, `dormant` and `heavySlots`. With `heavySlots` absent the TEXT output is unchanged
  (existing CLI tests are the oracle) and `--json` gains `heavySlots: 1` — new code always emits the key, old code never does,
  which is what the rollout check reads (audit H5).
- Slot 2 and dormant lines print whenever they are OCCUPIED, whatever `heavySlots` says (so a rollback to 1 can be watched
  draining); the `slots:` line prints whenever `heavySlots` is set.
- With `heavySlots: 2` the text shows `heavy slot 1: ...`, `heavy slot 2: FREE | HELD ...`, each dormant run
  (`reclaimed from <repo> at HH:MMZ; idle | AWAKE since HH:MMZ (counted)`), and `slots: 2 (slot 2 when CPU < 60% and commit >=
  14.0 GB free, measured after the last start + 2 min)`.
- `heavyStartVerdict` gains the second slot: with slot 1 held by another repo, "may start heavy now: yes (slot 2)" only when
  slot 2 is free, capacity allows and host room is measured; otherwise the reason names what is missing.
- A reclaimable holder is named: `idle: reclaimable by the next waiter (tree idle N min)`; `forceSuggestion` keeps its role for
  unmeasured or non-runner holders.

### D6. Turn bookkeeping sees both slots

`settleTurn` and `endTurnWorkGone` ask "does the turn's repo hold a slot" over both records (`holdsSlot(lease, repoKey)`). An old
client that reads only `heavy` can at worst end a turn early (fewer privileges, never more runs).

### D7. CLI

`fleet lease slots --count <1|2>` / `--clear` (machine config, not journalled, like `lease turn`). Lowering to 1 never preempts
anything: a slot-2 holder and dormant runs finish; no new slot-2 grant or reclaim follows (both are behind the one switch).
`lease release --force --reason "<why>" --dormant <holder@repo>` clears a dormant entry a person has judged gone (journalled,
`forced-release` event — an existing kind).

### D8. Mixed versions and rollout

| State on disk | Old client (`284afc65`) does | New client does |
|---|---|---|
| no `heavySlots` (every file before step 4) | today's behaviour | **today's behaviour exactly**: no slot 2, no reclaim, never writes `heavy2`/`dormant` |
| `heavySlots: 2`, `heavy` held, `heavy2` held | acquire refused `held` (fail closed) | refused (both full) unless a holder is reclaimable |
| `heavySlots: 2`, `heavy` held, `heavy2` null | refused `held` | slot 2 if D3 holds |
| `heavy` null, `heavy2` held (only after an OLD client released `heavy`) | may grant `heavy` on the old rules (host 90%, CI marker, turns) → 2 runs | promotes `heavy2` (N1) on its next write |
| awake dormant run present | does not see it; may start a run | counts it |
| any | preserves `heavy2`/`dormant`/`heavySlots` on every write (top-level `.passthrough()`, every decision spreads the lease) — proved by the legacy test | — |

Rows 4 and 5 are the only states where the new rules are bypassed, and both need `heavySlots: 2` (set only after the
re-sync) AND an old client still running somewhere (a stale worktree's synced copy). Row 4 is at most 2 runs, never 3, never two
holders in one record; row 5 is the dormant excess D4 already bounds, made one start larger by an old client.

**Rollout order** (the coordinator does the merge and the syncs):
1. Merge the PR (squash, `--match-head-commit` at the audited head). Nothing changes on the machine: `heavySlots` is absent.
2. Re-sync wine-cellar-app, ai-organiser, storyline (`npm run sync -- --target <name>` from CES, one at a time).
3. Check each consumer: its `scripts/.claude-skills/lib/fleet/lease-model.mjs` equals CES main's (banner aside), and
   `node scripts/.claude-skills/fleet.mjs lease status --json` carries the `heavySlots` key (old code never emits it).
4. Then, and only then: `node scripts/fleet.mjs lease slots --count 2` (Louis approved the cap). This enables slot 2 and reclaim.
5. Rollback: `lease slots --count 1` stops new slot-2 grants and reclaims at once, preempting nothing. Before reverting the
   code, wait until `lease status` shows slot 2 and `dormant` empty: a revert while they are occupied leaves records the old
   code does not read (still at most what was already running; nothing new starts against them on the old rules except row 4).

### Execution model (Phase 1.5)

Each decision is one read-decide-write inside `transactLease` (the file lock): normalisation, settle, admission, reclaim and the
write are one atomic step, so two waiters can never both take slot 2 or both reclaim one record. The host measurement happens
before the lock (as today); slot 2 bounds its age inside the transaction (D3 4a: at most 20 s, and after every active launch +
2 min), so a reading taken before another contender's grant can never admit slot 2.

## 6. Sustainability Notes

- **Assumption: two is the right cap.** `heavySlots` is validated as 1..2 in the schema; raising it later is a schema-range change
  plus N2/N3 generalised to a list. Not built now (YAGNI: no requirement for 3, and the box saturates with two at peak).
- **Assumption: the thresholds.** Env-overridable, labelled with their data; §M adds the confirming measurement.
- **Right-sizing**: band-aid = shorten `turnMin`, or have a person force the slot each time; over-built = an N-slot scheduler with per-run CPU
  budgets and a load predictor. Chosen = one extra record behind a machine switch, admitted on the one host reading the lease
  already takes — the smallest change that serves the measured need (two runs fit; one slot starves a 90-minute run).

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Slot model**: `heavy2`, `heavySlots`, `SECOND_SLOT`, `LIMITS.reclaimIdleMs` in the schema; the slot helpers
(`slotOf`, `withSlot`, `holdsSlot`, `normalizeSlots`, `liveRecords`); holder operations slot-aware; turn bookkeeping over both
slots; `lease slots` config decision. Files: `scripts/lib/fleet/lease-model.mjs` (modify), `scripts/lib/fleet/lease-slots.mjs`
(create), `scripts/lib/fleet/lease.mjs` (modify), `scripts/lib/fleet/lease-turns.mjs` (modify), `tests/fleet-lease-slots.test.mjs`
(create).

**Phase 2 — Slot-2 admission**: the host-room assessment and its env limits; `withHost`; the slot-2 stage in `decideAcquire`;
`turnRule` `secondSlot` option; `launchedAt` (`decideLaunched` before `job()`, refreshed by `decideAttach`). Files: `scripts/lib/host-load.mjs` (modify), `scripts/lib/fleet/lease-host.mjs` (modify),
`scripts/lib/fleet/lease.mjs` (modify), `scripts/lib/fleet/lease-turns.mjs` (modify), `scripts/lib/fleet/lease-run.mjs` (modify),
`scripts/lib/fleet/lease-cmd.mjs` (modify), `tests/fleet-lease-slots.test.mjs` (modify), `tests/fleet-host-load.test.mjs` (modify).

**Phase 3 — Idle reclaim**: `reclaimable`, the projection decision, the `reclaimed` journal entry, heartbeat/release outcomes for
a reclaimed run, the `dormant` list (accounting, wake, take-back, reaping), the `lease run` log lines. Files: `scripts/lib/fleet/lease-slots.mjs` (modify), `scripts/lib/fleet/lease.mjs`
(modify), `scripts/lib/fleet/lease-run.mjs` (modify), `tests/fleet-lease-reclaim.test.mjs` (create),
`tests/fleet-lease-idle.test.mjs` (modify: the "waiters still refused" case becomes "refused until `reclaimIdleMs` with a waiter").

**Phase 4 — Mixed-version proof**: the legacy-reader test. Files: `tests/fleet-lease-mixed-version.test.mjs` (create).

**Phase 5 — Surfaces and docs**: status lines, `--json`, the verdict, `lease slots` CLI, help text; participant rule 4b ("one heavy
slot" → the slots and how slot 2 is admitted), the lease runbook (reclaim, old-runner messages, rollout), the coordinator playbook
(enable after re-sync). Files: `scripts/lib/fleet/lease.mjs` (modify), `scripts/lib/fleet/lease-verdict.mjs` (modify),
`scripts/lib/fleet/lease-cmd.mjs` (modify), `skills/fleet/references/participant-rules.md` (modify),
`skills/fleet/references/lease-run.md` (modify), `skills/fleet/references/lease-slots.md` (create), `skills/fleet/SKILL.md` (modify),
`tests/fleet-heavy-verdict.test.mjs` (modify), `tests/fleet-lease-cli.test.mjs` (modify).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:size:gate`, `npm run size:ratchet:gate`,
`npm run guards:preflight`, the touched `tests/fleet-lease*` suites + `fleet-host-load` + `fleet-heavy-verdict`.

## 8. Risk & Trade-off Register

| Risk | Mitigation |
|---|---|
| A second run slows the first (shared cores); timing-sensitive tests may flake under contention | Admitted only under 60% measured, after the first run's ramp (4a); the CI marker still holds both slots back while same-host CI runs; §M's objectives decide whether the thresholds stand, with `lease slots --count 1` as the immediate fallback |
| 3-second reading catches a run in a quiet phase | Accepted and watched: worst case two runs in heavy phases at once (~100% CPU for a while); every later grant still meets the 90% gate; §M counts it |
| A wrongly reclaimed job wakes | Dormant accounting (D4): it counts again, blocks new starts, re-takes the next free slot; at most one excess per wrong reclaim, `dormant` capped at 4 |
| Old client in the mixed window | §D8: one switch, off until re-sync; worst case 2 runs (row 4) |
| `lease.mjs` (912 lines) crossing 1000 | New logic in `lease-slots.mjs`; status helpers move there if needed; `size:ratchet:gate` in close-out |
| `skills:size:gate` on participant-rules.md | Edit in place, net-neutral wording; detail goes to `lease-run.md` |

**Deferred, on purpose**: reclaiming one-shot `acquire` holders (independent: they hold no heartbeat, so D4's evidence does not
exist for them; it would need a waiter-side process-table read each poll, 5-6 s on a loaded box, and the holds in today's journal
were 1-3 minutes); a heartbeat for CES's synchronous pre-push (independent: a separate change in `prepush-lease.mjs`; without it
that holder is simply never reclaimable, the fail-closed direction).

## 9. Testing Strategy

Pure decisions over an injected clock and probe, as every lease suite does; never the real `~/.claude-fleet`.

- **Slot model** (`fleet-lease-slots.test.mjs`): `heavySlots` absent → never `heavy2`/`dormant`, no reclaim, decisions identical to
  today; N1 promotion; N2 same repo refused for slot 2; release/attach/reentry/heartbeat/release-to-CI-window of a slot-2 holder
  touch only `heavy2`; turn bookkeeping with the turn repo in either slot.
- **Admission**: room → slot 2 granted, basis `second-slot`, no turn started; no room / unmeasured / gate off / `heavySlots` 1 →
  refused `held` as today; a reading taken before the other holder's `launchedAt + settleMs` → `host-stale` (the H2 race, two
  contenders with one early reading); a reading older than `maxReadingAgeMs` → refused; a holder without `launchedAt`
  → `holder-unmeasured`; `launchedAt` NOT set by any grant, set by `decideLaunched` before `job()` and refreshed by `attach`; CI marker and CI precedence refuse slot 2; an awake dormant run fills the capacity; queue
  head goes first even while another repo's turn is active; a non-waiting repo joins the back; env limits parse, typo throws.
- **Reclaim** (`fleet-lease-reclaim.test.mjs`): idle 9 min → refused; 10 min + beating runner + healthy sampling + waiter →
  granted, record in `dormant`, `taken-over` event, journal `reclaimed`, idle repo's turn ended; stale heartbeat / stale sample /
  no `reclaimAware` (an old runner) / same repo / no projection grant / `dormant` full / `heavySlots` absent → not reclaimed; a
  dormant run's idle beat → still not counted; its active beat → `awakeAt`, counted, a fresh grant refused; a freed slot →
  taken back (`resumed`) ahead of the queue; release removes the dormant entry with no FAILED line; dead pid → reaped; stale heartbeat with a live pid → counted awake, never reaped; a record whose pid is in another scope
  → not reclaimable; an awake dormant run whose repo holds the other slot → not resumed (N2)
  (`runUnderLease` with fake timers for the runner side).
- **Mixed version** (`fleet-lease-mixed-version.test.mjs`): `git archive 284afc65 scripts/lib` into `.claude/tmp/legacy-lease-<pid>/`
  (inside the repo, so `zod` resolves) and import the OLD `lease.mjs` from there. Against files written by the NEW code: old
  `readLease` → `ok`; old acquire with both slots held → refused `held`; old acquire/release/heartbeat/turn/peak/announce ops
  preserve `heavy2`, `dormant` and `heavySlots` exactly; row 4 of §D8 → 2 records total, then a new acquire is refused (never 3);
  new code reading an old file → unchanged decisions. A failed `git archive` is a test FAILURE naming the remedy
  (`git fetch --unshallow`), never a skip: every environment that runs this suite has full history (`full-suite.yml` and
  `release.yml` check out with `fetch-depth: 0`; the pre-push sandbox is a worktree of the local clone). The pinned sha is a
  named constant, commented with the consumers' synced-copy hash (5612daad, banner-only diff).
- **Proof plan** (oracle → pass condition → evidence): each test above is written red first against the current code where it
  can be (slot 2, reclaim, promotion, `host-stale` fail on `284afc65`); the legacy test's positive control is a deliberately
  breaking fixture (a new `events` kind) that must make the old reader report `unreadable` — proving the harness can see a break.
  Evidence: the test names and their red→green runs in the PR body.

## M. Measurement: before merge, and after enabling

**Before merge** (recorded here with the command): real `lease run` heartbeats on this box — the scratchpad logger
(`cpulog.mjs`, `lease.json` every 5 s for 2 h) — give, per run, the longest stretch with no `cpuMovedAt` advance.
- Objective: `reclaimIdleMs` ≥ 2 × the longest legitimate quiet stretch observed. If any stretch ≥ 5 min is seen, the constant
  becomes twice it; if no `lease run` holder appears in the window, the value stays `derived` and says so (never "confirmed").

**Result (measured 2026-12-13, `cpulog.mjs` over 11:27Z-12:48Z, `lease.json` every 5 s, 968 samples)**: two real `lease run`
holders, a wine-cellar-app gate (697 beating samples, longest stretch without a `cpuMovedAt` advance 0.0 min) and an
ai-organiser gate (26 samples, 1.0 min); host CPU p50 36.2%, max 99.9%. No stretch of 5 min or more, so `reclaimIdleMs`
stays 10 min. The window was 81 min of the 2 h asked for and holds two runs: a small sample, with failure criterion C
below as the backstop.

**After `lease slots --count 2`** (the coordinator's first two working days; read from `lease log` + `lease status`):
- Objective 1: time-to-slot for a waiter (journal `waiting` → `acquired`) falls — today's measured case is 34+ min for WCA.
- Failure criterion A: any pre-push or gate test timeout whose run overlapped a second holder → `lease slots --count 1`, then
  lower `FLEET_HOST_SLOT2_CPU_MAX_PCT` by 10 before re-enabling.
- Failure criterion B: a gate's acquire→release time with two holders above 1.5 × its single-holder median (same repo, same
  kind) → same action.
- Failure criterion C: any awake dormant run (a reclaim that was wrong) → raise `reclaimIdleMs` to 2 × that run's idle stretch.

## 11. Execution Clustering

- **Cluster A** — Phases 1-3 — fix-gate: yes
  - Additional files: `scripts/lib/fleet/lease-beat.mjs` (create), `scripts/lib/fleet/lease-grant.mjs` (create), `scripts/lib/fleet/operating-evidence.mjs` (modify), `scripts/lib/fleet/consumer-hold.mjs` (modify), `tests/helpers/fleet-slots-world.mjs` (create)
  - Coupling: slot-2 admission and reclaim are both stages of the one `decideAcquire`, share the capacity count (live records +
    awake dormant) and rely on the slot helpers and `normalizeSlots`; the audit must see the seam between them.
- **Cluster B** — Phases 4-5 — fix-gate: final
  - Coupling: the legacy proof and the status/verdict/docs read the on-disk shape Cluster A fixed.
  - Additional files: `scripts/lib/fleet/argv.mjs` (modify), `scripts/fleet.mjs` (modify), `scripts/lib/prepush-step.mjs` (modify)
- **Final gate**: consolidated Gemini review over the union diff.

## Audit trail

- `/audit-plan` SID `audit-plan-1797161731715-187384` (GPT, plan mode):
  - R1 SIGNIFICANT_GAPS H5/M2 — 6 accepted (unaccounted reclaimed job, stale-reading race, reclaim live before re-sync, idle not
    provable, status/rollout contradiction, unvalidated thresholds), M1 (shallow-clone fixture) overruled by GPT deliberation on
    evidence (every suite-running workflow uses `fetch-depth: 0`). Acceptance 86% → continue.
  - R2 NEEDS_REVISION H3/M1 — all 4 accepted (dormant reaping on a stale beat, reading age unbounded, grant ≠ launch, N2 vs
    resume). Acceptance 100% → continue.
  - R3 NEEDS_REVISION H3 — all 3 accepted (H1 as a deliberated compromise: awake dormant entries never auto-dropped; launch mark
    before `job()`; reclaim on the normalised projection). Round cap (3) reached → final gate.
- Final gate (Gemini, round 1): CONCERNS → `approve_with_debt` (0 blocking, 3 MEDIUM debt). All three folded in rather than
  carried: `host-stale`/`holder-unmeasured` added to `RETRYABLE` (G1); slot-2/dormant lines print whenever occupied, so a
  rollback can be watched draining (G2); §9 wording aligned with `launchedAt`, dormant entries keep the whole record and resume
  with `launchedAt = awakeAt` (G3). No second Gemini round (no blocking items).
