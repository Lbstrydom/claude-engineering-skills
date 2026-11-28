# Plan: `fleet lease run` — re-entry by live token, `--wait 0` never queues, `bad-request` distinct, CI participation
- **Date**: 2026-11-28
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLI + library; docs)
- **Target domain(s)**: `fleet`

Source: a consumer's field report after adopting `fleet lease run` for its heavy local runs (its GitHub Actions runner is
self-hosted on the same machine), and a /brainstorm synthesis (OpenAI, Gemini, a debate round, Claude) that agreed on the
four changes below and rejected preemption, host discovery and any CI bypass inferred from `CI=true`. Same-host CI policy
stays the consumer's; this plan documents it upstream.

Out of scope (owned elsewhere): running unleased with a warning in a fresh, unhydrated worktree (consumer-side); the stale
`skills:hydrate` recipe (another session).

## 1. Context Summary

All citations at `97ab8a81`.

### What exists

- `runUnderLease` (`scripts/lib/fleet/lease-run.mjs:178`) is the ONE implementation of acquire → bounded wait → job →
  release; `fleet lease run` (`scripts/lib/fleet/lease-cmd.mjs:97` `cmdRun`) and `sync:pr` (`scripts/sync-pr.mjs:187`
  `runLeased`) both call it.
- Every acquire is `exclusive` (`lease-run.mjs` `req`), so a second `lease run` under the same identity is refused `held`
  (`scripts/lib/fleet/lease.mjs:73`). That is why a nested `lease run` inside a leased command today exits 75: the consumer
  works around it in its own wrapper with a bare `LEASED_RUN_HELD=1` flag, which is not proof the lease is still held.
- `runChild` (`scripts/lib/fleet/lease-spawn.mjs:67`) spawns with no `env` option (`:72`), so the child inherits
  `process.env`; the only way to hand a child a value is to mutate `process.env`.
- Every refusal in `decideAcquire` that means "someone else has the slot" goes through `waitRefusal`
  (`lease.mjs:59`), which calls `openWait` and queues the REPO (one entry per repo, kept up to `LIMITS.maxWaitMs` = 12 h,
  `scripts/lib/fleet/lease-model.mjs:36`). `runUnderLease` then gives up with `keepPlace: true` (`lease-run.mjs:232`), so a
  `--wait 0` refusal leaves the repo queued for 12 hours.
- That waiter is what downgraded the holder's `--end-turn`: `decideRelease` keeps the turn when the releasing repo has its
  own waiter entry (`lease.mjs:214-216`, `turnKept: same-repo-waiting`).
- `runUnderLease` returns `{ran: false, outcome: 'bad-request'}` (`lease-run.mjs:229`), the same `ran: false` as a refusal.
  The CLI already maps it to `ArgvError` → exit 2 (`lease-cmd.mjs:135`, `scripts/fleet.mjs:185`), but `sync:pr`
  (`scripts/sync-pr.mjs:277`) reads every `!leased.ran` as `deferred` — "run again when it is this repo's turn" — so an
  invalid request reads as a wait for the slot.
- `--priority` (`lease.mjs:102-106` → `higherWaiting`, `lease.mjs:166-173`) is consulted only among runners in the
  REQUESTER'S OWN repo's waiter entry; cross-repo order is `turnRule`'s (`scripts/lib/fleet/lease-turns.mjs:183`), which
  never reads priority; a live holder is never preempted (admission refuses a held slot). The only other use is eviction
  order at the runner cap (`lease-model.mjs:403`).

### Code Trace

`fleet lease run` → `cmdLease` (`lease-cmd.mjs:172`) → `cmdRun` (`:97`) → `runUnderLease` (`lease-run.mjs:178`) →
`runDecision` (`:131`) → `decideAcquire` (`lease.mjs:44`) → [refused] `waitRefusal` (`:59`) → `openWait`
(`lease-model.mjs:344`) → back in `runUnderLease`, `giveUp(…, keepPlace=true)` (`lease-run.mjs:232`) →
`decideWithdrawRunner` (`lease.mjs:179`) → `withdrawRunner` (`lease-model.mjs:445`, `keepPlace` turns the entry `pidless`);
[granted] job → `runChild` (`lease-spawn.mjs:67`) → release `decideRelease` (`lease.mjs:202`) → `leaseRunResult`
(`lease-cmd.mjs:132`) → exit code.

### Does anything rely on zero-wait enqueueing?

- **`sync:pr` does.** Its `--lease-wait` defaults to 0 (`scripts/sync-pr.mjs:148`) and its deferred line promises
  "queued; run again when it is this repo's turn" (`:279`). Its design (one run per consumer, deferred and re-run by a
  person) depends on the deferred consumer holding a place. It is preserved EXPLICITLY (see D2), not by default.
- The one-shot `lease acquire` queues on refusal by design (lease.md: "A refusal queues your repo"); it is a different
  verb with its own documented contract and is unchanged.
- Tests that assert the old `lease run` behaviour (`tests/fleet-lease-run.test.mjs:174`, `tests/fleet-lease-run-cli.test.mjs:35`)
  are updated: that behaviour is what this plan removes.

### Neighbourhood considered

`get-neighbourhood` (coverage `verified`, 2522 eligible): `decideAttach` (`lease.mjs:188`) is **precedent**
(`above-floor-standout`) for the new token check — it checks identity, token and liveness against the live slot.
**Decision: a sibling, not a reuse.** `decideAttach` mutates the lease (records a pid) and its token is optional; the
re-entry check must be read-only, must require the token, and must not record a pid (the outer runner's child pid is what
the heartbeat measures). The sibling uses the same predicates (`sameIdentity`, `classifyHeavy`), so there is no second
definition of "the live holder". `runUnderLease`, `decideAcquire`: `review`.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant Outer as lease run (outer)
  participant Lease as lease.json
  participant Child as child tree
  participant Inner as lease run (nested)
  Outer->>Lease: decideAcquire (exclusive)
  Lease-->>Outer: granted, token T
  Outer->>Child: runChild(env: FLEET_LEASE_RUN_TOKEN=T)
  Child->>Inner: fleet lease run -- cmd
  Inner->>Lease: decideReentry(identity, T) read-only
  alt T is the live holder's token for this identity
    Lease-->>Inner: ok
    Inner->>Inner: runChild(cmd) - no acquire, no queue, no release, no turn change
  else stale, other identity, expired or free
    Lease-->>Inner: not ok (reason)
    Inner->>Lease: decideAcquire as today (refused held -> 75)
  end
  Outer->>Lease: release (owns release, heartbeat, --end-turn)
```

### D1 — Re-entry by a LIVE token (#5 single source of truth, #13 validation, #15 error handling)

- `runChild` gains `env` (default `undefined` = inherit, byte-identical spawn options otherwise). Callers stop mutating
  `process.env`.
- `cmdRun` passes `env: {...process.env, FLEET_LEASE_RUN_TOKEN: token}` to the child. The name is one exported constant,
  `LEASE_RUN_TOKEN_ENV` in `lease-run.mjs` (#4, no hardcoding in two places).
- New pure `decideReentry(lease, {identity, token}, now, probe)` in `lease.mjs`, beside `decideAttach`. It returns
  `{ok: true, heavy}` only when ALL hold: the slot has a holder; `sameIdentity(heavy, identity)`; `heavy.token === token`;
  `classifyHeavy(...).state === 'held'`. Otherwise `{ok: false, code, reason}` with code `free` | `not-holder` |
  `stale-token` | `expired` | `bad-request` (token not a 16-hex string). It never returns a `lease`, so `runDecision`
  writes nothing.
- **One validation boundary (audit R1 H3).** The request checks at the head of `decideAcquire` (identity, kind, for, pid,
  note, priority) move into one exported `validateAcquireRequest(req)` in `lease.mjs`; `decideAcquire` calls it first, as
  today, and `runUnderLease` calls it BEFORE choosing re-entry or acquisition. An invalid request is `bad-request` (D3)
  with a live token, without one, and with a stale one: the fast path never skips validation.
- `runUnderLease` gains `inheritedToken`. When set, it first runs `decideReentry` through `runDecision` (the same
  transaction seam, so a test injects it like every other effect). On `ok`, it installs the stop-signal handlers, runs
  the job with that token (`attach` is a no-op returning false: the outer runner's recorded child pid stays), and returns
  `{ran: true, outcome: 'ran', nested: true, result, token, released: null}` — NO acquire, NO waiter, NO heartbeat, NO
  release, NO turn change. On not-ok, it logs once why the inherited token was not honoured, and proceeds exactly as today
  (`exclusive` acquire). So a stale token after release reads as **unleased**: the nested run must acquire like anyone
  else, and a second independent acquire with no valid token stays refused, as today.
- `cmdRun` reads `ctx.env[LEASE_RUN_TOKEN_ENV]` and passes it as `inheritedToken`. A nested run that was given
  `--end-turn`, `--wait`, `--priority`, `--for`, `--kind` or `--note` says once on stderr that they do not apply (the outer
  run owns the lease). Its own `--timeout` still bounds ITS command (it is a child deadline, not a lease ceiling).
- `leaseRunResult` treats `nested: true` as "nothing to release" (not a failed release), exit = the command's code.
- **What the reuse covers, stated in the docs**: the token is inherited by the whole process tree, so parallel siblings
  under one lease all pass through and are NOT serialized against each other. Identity must match: a nested run in another
  checkout, or with a different `--id`, is another identity and acquires (and is refused) as today.
- **Containment invariant (audit R1 H1).** The check is made once, and that is sound because of WHERE a token comes from:
  only the outer run's child environment carries it, so a passing nested run is a descendant of the outer run's child. The
  outer releases only after that child's root has exited (and, on a stop, after the tree stop), and its heartbeat renews
  while the tree is busy, so the lease the check saw outlives the nested command. The one way out is runChild's existing
  stated limit — a descendant that detaches on purpose (`setsid`, a daemon), or a root that exits normally while
  descendants run on — which nesting neither creates nor widens; the docs say so. A token copied by hand into an unrelated
  shell is cooperative misuse, like passing another session's `--token`. Test: the outer `released` journal entry comes
  after the nested child's exit (its marker file's mtime precedes the release).
- **`sync:pr` does not participate (audit R1 M1).** It neither reads nor passes the token: its job runs in the CONSUMER
  repo, a different identity, so a pass-through could not apply. A `lease run` inside a sync:pr job is refused as today
  (safe: nothing runs unleased). Documented as a limitation.

### D2 — `--wait 0` never queues (#14 idempotency, #18 backward compat)

- `decideAcquire` honours `req.queue === false`: `waitRefusal` then neither opens nor joins (so neither creates nor
  refreshes) a waiter; it records the refusal through the existing `journalRefusal` (the same path a full queue takes,
  compressed when repeated) and returns `queued: false`. Everything before it — bad request, exclusivity, admission, the
  turn rule, the in-repo priority — is unchanged, so "don't queue me" is not "jump the queue": the same refusal comes back,
  without the side effect.
- `runUnderLease` gains `queueOnRefusal`, defaulting to `waitMin > 0`, and sends `queue: false` when it is false.
  `lease run --wait 0` therefore never queues; `--wait N>0` is unchanged (it queues while it waits; at its deadline it
  keeps its place, as before).
- **Withdraw only what this invocation registered (audit R1 H2).** `runUnderLease` tracks `registered` — set when a
  refusal came back `queued: true` (its runner was recorded). `giveUp` runs `decideWithdrawRunner` only when `registered`;
  a `--wait 0` refusal therefore writes no withdrawal at all, and a pre-existing same-repo entry (another session's
  runner, or a pid-less request) is untouched. Test: seed a same-repo waiter with another runner, refuse a `--wait 0` run,
  assert `waiters` deep-equal before and after.
- `sync:pr` passes `queueOnRefusal: true` explicitly, keeping its documented "deferred, queued; run again" contract. A
  library caller that wants the old behaviour says so; nobody gets it by default.
- No `--if-free` flag: a fixed `--wait 0` is that.

### D3 — `bad-request` is distinct (#15)

- `ran` keeps meaning "did the child run?". `runUnderLease`'s `bad-request` return gains `code: 'bad-request'` and
  `waitedMs`, and its JSDoc names it as its own outcome: the caller's input was invalid, nothing was acquired or queued,
  retrying cannot help.
- CLI: unchanged route, now pinned by a test — `ArgvError` → exit 2, never 75 or 70, and stderr never says REFUSED.
- `sync:pr`: `outcome === 'bad-request'` counts as `errored` with a "the lease request was invalid" line, never `deferred`.
- A child that really runs and exits 75 stays the child's own result (exit 75, no REFUSED line, `childExit: true`).
- **Exit status alone is ambiguous; `--outcome-file` is the channel (audit R1 H4, R2 H1).** A child may itself exit 75
  or 70, and a child that runs a refused NESTED `lease run` prints that run's stderr marker on the same inherited stderr,
  so neither the exit code nor the stderr text can say which invocation did not run (the library can: `ran`). New
  `lease run --outcome-file <path>`, written only by THIS runner:
  - **identity is the path, and the path must be fresh (audit R3 H1)**: the CALLER passes a path unique to this
    invocation (e.g. under the CI job's temp dir, named by run id and attempt) that does not exist yet. Before any lease
    read the runner RESERVES it with an exclusive create (`atomicWriteFileSync(..., {exclusive: true})`) of
    `{v: 1, state: 'running', invocation, pid}`; if anything exists there (an earlier record, or a concurrent run's
    reservation) it is an argument error (exit 2) and nothing is written or removed, so two runs can never both run
    against one path (audit-code R1 H1);
  - after the outcome is known and the release has run, it replaces ITS OWN reservation (re-read: same `invocation`,
    still `running`) atomically with `{v: 1, state: 'done', invocation, ran, outcome, code?, exitCode, released?,
    nested?, treeStopFailed?}`. A reservation that is no longer its own is left as found; a failed write is said on
    stderr, and the exit becomes 70 when the command did not run — when it ran, the exit stays the command's;
  - `bad-request` (after the reservation) writes `{ran: false, outcome: 'bad-request'}` too, exit 2;
  - consumers read only `state: 'done'`: **`running` after the runner exited, missing or malformed = unknown** (killed
    before writing: SIGKILL, power loss) — never green, never "tests failed".
  The stderr marker (`The command did NOT run.`) stays as the human line. Tests: a child that runs a refused nested
  `lease run` and propagates its 75 → outer file `ran: true, exitCode: 75`; a child that prints the marker itself →
  `ran: true`; a refused run → `ran: false, outcome: 'not-granted'`; an existing file at the path → exit 2, file
  byte-unchanged, command not run; an exclusive write that loses to a file created mid-run → stderr says so.

### D4 — CI participation, documented; NO CI detection in CES

Documentation only, in a new `skills/fleet/references/lease-run.md` (see §7 for why a new file):
- Remote CI (a hosted runner, another machine) bypasses the lease explicitly: it does not run `lease run`.
- CI on the SAME machine (a self-hosted runner) participates: one `lease run` around its heavy phase, not per step.
- A did-not-run must never read green and never read as a test failure. One decision table, from `--outcome-file`
  (never from the exit code, which a child can share): `ran: false` → a distinct, visible "not run" state; `ran: true` →
  the command's own `exitCode` decides; unknown (missing/malformed) → not green, and not a test failure.
- The trade-off, stated: on a shared host a cooperative lease cannot make CI both start immediately and never overlap a
  developer run; `--wait N` queues the CI job, and a queued job holds the only runner while it waits.
- `--priority high`, described only as the code does it (§1): it orders runs within ONE repo's waiter entry; it does not
  move a repo ahead of another repo's waiter and never takes a slot from a live holder. A self-hosted CI job of repo A at
  high priority goes ahead of A's own normal waiting runs only.

Right-sizing:
- **Band-aid**: document the consumer's `LEASED_RUN_HELD=1` flag upstream, and tell `--wait 0` users to
  `lease wait --cancel` afterwards.
- **Over-engineered**: a lease-hierarchy model (child leases, a sub-slot per sibling, a CI mode with detection and
  preemption).
- **Chosen**: one read-only check against the record that already decides who holds the slot, one request flag on the
  existing refusal path, one explicit caller opt-in — each a direct function of the reported failure.

## 6. Sustainability Notes

- Assumes the token is the slot's fencing identity (it already is, for `attach`/`release`/renew). If a renewal ever
  rotated the token mid-run, nested runs started before it would fall back to acquiring and be refused — the safe
  direction, and visible on stderr.
- The env var is inherited by anything the command starts, including a nested `lease run` in another repo (different
  identity → no effect) — harmless by construction.
- `queueOnRefusal` is the seam if another caller needs the queue-on-refusal behaviour.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Re-entry by live token**: `runChild` `env`; `decideReentry`; `runUnderLease` `inheritedToken`; `cmdRun`
passes and reads the token; `leaseRunResult` handles `nested`. Files: `scripts/lib/fleet/lease-spawn.mjs` (modify),
`scripts/lib/fleet/lease.mjs` (modify), `scripts/lib/fleet/lease-run.mjs` (modify), `scripts/lib/fleet/lease-cmd.mjs`
(modify), `tests/fleet-lease-run.test.mjs` (modify), `tests/fleet-lease-run-cli.test.mjs` (modify).

**Phase 2 — `--wait 0` never queues**: `req.queue` in `decideAcquire`; `queueOnRefusal` in `runUnderLease`; `sync:pr`
opt-in; refusal text says "not queued". Files: `scripts/lib/fleet/lease.mjs` (modify), `scripts/lib/fleet/lease-run.mjs`
(modify), `scripts/lib/fleet/lease-cmd.mjs` (modify), `scripts/sync-pr.mjs` (modify), `tests/fleet-lease-run.test.mjs`
(modify), `tests/fleet-lease-run-cli.test.mjs` (modify), `tests/fleet-lease-runners.test.mjs` (modify),
`tests/sync-pr-lease.test.mjs` (modify).

**Phase 3 — `bad-request` distinct, and the outcome channel**: return shape + JSDoc; `sync:pr` routes it to `errored`; `lease run --outcome-file`. Files: `scripts/lib/fleet/lease-cmd.mjs` (modify),
`scripts/lib/fleet/lease-run.mjs` (modify), `scripts/sync-pr.mjs` (modify), `tests/fleet-lease-run.test.mjs` (modify),
`tests/fleet-lease-run-cli.test.mjs` (modify), `tests/sync-pr-lease.test.mjs` (modify).

**Phase 4 — Docs**: the `lease run` section moves out of `lease.md` (11,975 of its 12,000-character cap) into a new
`lease-run.md` with nesting, `--wait 0`, outcomes and CI participation; `lease.md` keeps a one-line pointer; SKILL.md gets
the reference-index row and sheds characters elsewhere so it stays inside the size ratchet's tolerance (no baseline is raised). Files:
`skills/fleet/references/lease-run.md` (create), `skills/fleet/references/lease.md` (modify), `skills/fleet/SKILL.md`
(modify).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:check`, `npm run skills:size:gate`,
`npm run docs:synced-links:gate`, the lease test files, then `npm test`.

## 8. Risk & Trade-off Register

- **A `--wait 0` caller never accumulates a place**, so under contention a polling `--wait 0` loop can wait behind
  queued repos indefinitely. That is the asked-for meaning ("don't queue me"); a caller that wants a place uses `--wait N`
  or `lease wait`. Documented.
- **Siblings are not serialized** under one lease: two heavy children of one leased command both run. Documented; it is
  the honest meaning of "this process tree holds the slot".
- **A heartbeat-expired lease** (idle tree for 30 min) no longer passes through; the nested run is refused
  (`expired-pid-alive`, exit 75). Safe direction; documented.
- **Older checkouts** sharing `lease.json` ignore the token env and keep queuing on refusal; the lease file format is
  unchanged (no new keys), so nothing to migrate.
- Deferred: making `sync:pr` stop queueing on deferral — its own contract, decided separately.

## 9. Testing Strategy (tests land in the same commit, each with a positive control)

| Behaviour | Oracle (red before the change) | Positive control |
|---|---|---|
| held slot → command does not run, says why | CLI: B holds; A `lease run --wait 0 -- write marker` → 75, no marker, stderr `REFUSED (held)` + `did NOT run` | same command with the slot free writes the marker, exit 0 |
| nested run with a live token passes through | CLI: outer `lease run -- node nested.js` whose script runs `fleet lease run -- write marker` → marker written, exit 0, ONE `acquired` and ONE `released` in the journal; unit: `runUnderLease({inheritedToken: live})` never calls transact for acquire/release | without the token (env scrubbed) the same nested run exits 75 `held` |
| stale token does not pass through | unit: token of a released slot / another identity / an expired slot → `decideReentry` not ok with its code; `runUnderLease` falls back to acquire | live token → ok |
| `runChild` `env` | the child sees the passed var; `process.env` is not mutated | omitted `env` → child sees inherited env |
| `--wait 0` refusal leaves waiters unchanged | unit + CLI: `waiters` deep-equal before/after; no `waiting` journal entry | `--wait 1` refusal does queue |
| `--end-turn` unchanged by a `--wait 0` refusal | unit: holder releases `--end-turn` after a same-repo `--wait 0` refusal → turn yielded, no `turnKept`; identical to the release with no refusal | the old path (`queueOnRefusal: true`) → `turnKept` |
| `bad-request` distinct | CLI: `--kind bogus` / `--priority bogus` → exit 2, no marker, no REFUSED line; library: `outcome 'bad-request'`, `code 'bad-request'`, nothing written; `sync:pr` counts it as error, not deferred | valid kind → runs |
| `--outcome-file` names THIS invocation | CLI: child runs a refused nested `lease run` and exits 75 → outer file `ran: true, exitCode: 75`; child prints the marker itself → `ran: true`; an existing file at the path → exit 2, left untouched; a second run reserving the same path while the first runs → exit 2 | a refused run → `ran: false` |
| child's own 75 passes through | CLI: `lease run -- node -e "process.exit(75)"` → 75, no REFUSED, slot released | — (it is the control for the REFUSED row) |
| `sync:pr` still queues on deferral | existing `tests/sync-pr-lease.test.mjs` queued assertion stays green | — |

Proof oracle: each row is a red test before the change (the nested/`--wait 0`/`sync:pr bad-request` rows fail on
`97ab8a81`), green after; the report shows the test names and `npm test` totals.

## Audit trail

- `/audit-plan`: 3 GPT rounds (cap). R1 H:4 M:1, R2 H:1, R3 H:1 M:1 — 8 findings, 8 accepted (acceptance 100% every
  round): validation before the re-entry fast path, withdraw only own registrations, the containment invariant, sync:pr
  non-participation, and the outcome channel (stderr marker → `--outcome-file` → fresh-path identity + exclusive write).
- Final gate: Gemini (`gemini-4-argon`) round 1 — APPROVE, gate `approve`, 0 blocking, 0 debt.
