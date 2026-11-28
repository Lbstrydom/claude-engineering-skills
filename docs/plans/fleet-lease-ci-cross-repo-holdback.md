# Plan: `fleet lease run --ci` — a waiting same-host CI job holds back fresh grants from every repo
- **Date**: 2026-11-28
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLI + library; docs)
- **Target domain(s)**: `fleet`
- **Depends on**: docs/plans/fleet-lease-run-reentry-and-zero-wait.md

Source: a consumer whose GitHub Actions runner is self-hosted on the same developer machine. Its CI now takes part in the
lease (documented by the plan above), but nothing in the lease gives a waiting CI job the slot ahead of OTHER repos'
local sessions, so joining only makes CI refusable. Measured (consumer-reported, 2026-11-28): three CI step-budget timeouts in
one day with zero test failures — one step's 10.2 min quiet baseline hit its 26 min budget twice; another ran 1.93x its
10m19s baseline into its 20 min budget while foreign load rose from 52 to 110 CPU-s/min, from OTHER repos' local sessions.
A quiet-host control showed the wrapper itself costs nothing (10.4 min wrapped vs 10.5 min unwrapped).

Out of scope: preemption of any kind (a live holder is never cut, never refused a renewal it would otherwise get); CI
detection from the environment; the consumer's own workflow change (it adds `--ci` after this lands).

## 1. Context Summary

All citations at `c622c845` (main, includes #550).

### What exists

- `decideAcquire` (`scripts/lib/fleet/lease.mjs:44`) decides every grant: validation → `settleQueue` → exclusivity →
  stage 1 `admissionCheck` (windows, the slot) → stage 2 for a FRESH grant only (`!(cur && mine)`, `:97`): `turnRule`
  (`scripts/lib/fleet/lease-turns.mjs:183`), then stage 2b `higherWaiting` (`lease.mjs:202`). A renewal/rotation (`:107`)
  is judged by `turnRule` on a projection and never by 2b.
- `higherWaiting` reads ONLY the requester's own repo's waiter entry: `--priority high` orders runs inside one repo.
  `turnRule` never reads priority: cross-repo order is waited-longest-first plus the incumbent turn.
- A waiting `lease run` is a RUNNER on its repo's waiter entry (`RunnerSchema`, `scripts/lib/fleet/lease-model.mjs:157`:
  holder, pid, scope, priority, forMin, since, at), recorded by `withRunner` (`:392`) on every refused poll, and reaped by
  `reapRunners` (`:417`, called first in `settleQueue`) when its pid is dead in this scope or it has not polled for
  `LIMITS.runnerStaleMs` (10 min, `:53`). Only a runner request (`exclusive` + pid, `isRunnerRequest`, `:373`) records one.
- `runUnderLease` (`scripts/lib/fleet/lease-run.mjs:195`) polls every ~30 s (±20%) while `--wait` lasts; `RETRYABLE`
  (`:64`) lists the refusal codes it keeps waiting on. Since #550, `--wait 0` sends `queue: false` and records nothing.
- #550's re-entry (`decideReentry`, `lease.mjs:189`) is read-only: a nested run under a LIVE token never calls
  `decideAcquire`.
- Basis `gap` already exists as a fresh grant that starts and ends no turn (`lease.mjs:154`).

### Code trace (the fresh-grant path a local run takes while CI waits)

`fleet lease run` → `cmdRun` (`lease-cmd.mjs:101`) → `leaseRun` (`:169`) → `runUnderLease` → `decideAcquire` → stage 1
admits a free slot → `turnRule`: CI's checkout is just another waiting repo, so a repo that waited longer, or an active
incumbent turn, goes first; and a repo that arrives while CI sits between two polls on a free slot is granted `no-waiters`
/ `head` only if CI is not queued — with CI queued it depends purely on `since`. Nothing makes CI first.

### Neighbourhood considered

`get-neighbourhood` (k 8): `decideReleaseToCiWindow` (`precedent`) — the sync:pr hand-off of the slot to a CI *window*
the releaser declares; a different mechanism (a window is announced reality, not a waiting job) and not reusable here.
`wouldFit`, `turnRule`, `higherWaiting` are the siblings the new stage sits beside; all `review`.

## 2. Proposed Architecture

One new pure stage, `ciPrecedence`, in `lease-turns.mjs` (it is queue ORDER, which that module owns), called from
`decideAcquire`'s fresh-grant branch BEFORE `turnRule`. Everything else is a declaration flag, one schema key, one retry
code and docs.

### D1 — Declaring CI is explicit: `lease run --ci`, nothing inferred

- CLI: `fleet lease run --ci --wait <1-720> ...`. Library: `runUnderLease({ ci: true })` → `req.ci = true`.
- `CI`, `GITHUB_ACTIONS` and every other environment variable are NEVER read for this (a test pins it: `CI=true`
  without `--ci` holds nothing back). A developer shell can export `CI=true`; a flag is a deliberate act in a workflow file.
- Validation, at TWO boundaries with one error contract (`bad-request`): `validateAcquireRequest` (shape, so a nested run
  is validated alike): `ci` is OPTIONAL — absent means not CI, so every existing acquire, renewal and
  `lease run` is valid unchanged; `false` is accepted; any other non-boolean is refused; `ci: true` only on a runner request (`exclusive` with a pid) — a one-shot
  `acquire` has no long-lived pid, so nothing could ever prove it gone, and it could hold the machine for 12 h.
  `runUnderLease` (the shared run boundary the CLI and every library caller use): `ci: true` needs a whole-number
  `waitMin >= 1` — zero, missing or non-integer is `{ran: false, outcome: 'bad-request'}` before anything is read or
  queued; the CLI maps it to exit 2 as it does every `bad-request`. Reason: a CI run that does not wait records no runner
  and holds nothing back, so the flag would be a silent no-op.
- The runner record gains `ci: true` (`RunnerSchema`: `ci: z.literal(true).optional()`); `.passthrough()` already keeps it
  for older checkouts. `withRunner` writes `ci: true` ONLY for a CI runner and omits the key otherwise (`false` and absent are never persisted), so
  every written record parses; at `maxRunners` a non-CI runner never evicts a CI one.

### D2 — The rule: `ciPrecedence` (a new stage, not inside `turnRule`)

A CI runner `r` (in ANY repo's waiter entry, after settling, so reaped runners are already gone) *can go* when
`admissionCheck(lease, {repoKey: entry.repoKey, holder: r.holder}, r.forMin, now, probe).ok` — the same predicate
`higherWaiting` and `wouldFit` use. Excluding the requester's own runner (`sameRunner`). **Ordering key**: a CI runner's
`since` (kept across polls by `withRunner`, so it is the run's FIRST refused attempt); a CI request with no recorded runner
yet (its first attempt) orders at `now`, i.e. behind every CI runner already waiting — the same "not yet queued joins the
back" convention `turnRule` uses (`lease-turns.mjs:198`). Ties: repoKey, then holder, then pid (total order).

| Request | A CI runner that can go exists? | Result |
|---|---|---|
| not CI | no | `null` — fall through to `turnRule` + stage 2b, unchanged |
| not CI | yes | refused **`ci-waiting`**: "a CI job of `<repo>` (`<holder>`) has waited since HH:MM and goes first" |
| CI | an EARLIER CI runner can go (by `since`, ties by repoKey then holder) | refused `ci-waiting` (CI runs queue among themselves, oldest first) |
| CI | no earlier one | granted, basis **`ci`** — ahead of the turn order and of stage 2b |

Why a separate stage and not a branch inside `turnRule`: `turnRule` is the developer-session fairness rule (turns,
incumbent, backfill) and is reused for renewals and announces; CI precedence must apply to fresh grants only and must
NOT leak into renewals (that would refuse a live job's extension — preemption by attrition). A stage called only from the
fresh-grant branch makes that structural. Why the CI request itself must bypass `turnRule`: holding back everyone else
while CI still answers to the turn order deadlocks — CI refused `turn` (another repo is head or incumbent), that repo
refused `ci-waiting`, the free slot idles until a lapse. The earliest CI runner that can go is always grantable on its own
next poll (it passed the same admission predicate). In normal operation that bounds the hold-back to one poll interval
(~30 s ±20%) per hand-over; it is NOT a guarantee: a CI runner that stops polling (stalled, or killed in another pid
scope that cannot be probed) holds back until `runnerStaleMs` (10 min) reaps it, and one whose admission changes (a
window opens) stops holding back at once because the "can go" predicate is re-evaluated on every decision.

**Cost per decision**: at most `maxWaiters` (20) entries x `maxRunners` (10) = 200 `admissionCheck` calls, each over at
most `maxWindows` (50) windows, all in memory under the lease lock that the decision already holds; one pass collects the
able CI runners and sorts them once. No new I/O. No wall-clock assertion (a loaded host would fail it without a regression);
the bound is structural, and a test decides a saturated lease (20 x 10 CI runners) correctly.

### D3 — A `ci` grant starts and ends no turn

Like `gap`: `basis !== 'same-job' && basis !== 'gap' && basis !== 'ci'` guards `startTurn`. A CI checkout's turn would
hand it the 10-minute between-jobs gap after its release and block local repos for nothing. The incumbent's turn keeps
running on its own clock. The grant is not capped (the cap is for `in-turn`). It serves the CI repo's own wait (`served`),
subject to D3a. The journal's `acquired` entry records `basis: 'ci'`; `lease status` marks CI runners.

### D3a — Serving a grant keeps the repo's OTHER waiting runs (every basis)

Today every fresh grant ends the repo's waiter entry (`served`, `lease.mjs:153`), dropping any sibling runner; it
re-records on its next poll at the back with a new `since`. With CI precedence that loses state that matters: a short
non-CI run of a checkout may fit before a window that its longer CI sibling cannot, and serving it would drop the CI
runner. So, for every fresh grant (`basis !== 'same-job'`): when the entry holds any runner OTHER than the granted
request's own, the entry is kept — `since`, `episode`, refusals and the other runners unchanged (the repo keeps its place)
— and only the granted runner is removed; if the granted request was a pid-less one, `pidless` is cleared (it was served;
a still-waiting pid-less request re-marks it on its next refusal). Otherwise the entry ends `served`, as today. Tests: a
short same-repo non-CI grant before a window keeps its CI sibling's runner and `since`; a CI grant keeps a sibling CI
runner; an entry with no other runner still ends `served` (control).

### D4 — What a held-back run is told

`ci-waiting` goes through `waitRefusal` like `turn`/`priority`, and is added to `RETRYABLE`, so a `lease run --wait N`
keeps waiting. When the wait ends without a grant (or `--wait 0`): exit **75**, stderr reason naming the CI job, then
`The command did NOT run.`; `--outcome-file` `{ran: false, outcome: 'not-granted', code: 'ci-waiting'}`. Never a pass,
never a failure of the command. `--wait 0` (#550) still never queues. A plain `lease acquire` gets the same refusal (exit 3).

### D5 — A stale or dead CI waiter cannot block the machine

Only runners hold back, and runners are reaped by the existing rule: pid dead in this scope at the next settle; no poll
for 10 min otherwise (covers a CI runner in another pid scope — WSL, a container). `--wait` is bounded (≤ 720 min) and
required ≥ 1 with `--ci`; a CI that gives up withdraws its runner (`giveUp`). The 12 h waiter expiry still applies. A CI
runner that cannot go (a window blocks it) holds nothing back (the "can go" predicate).

### D6 — Interactions

- **No preemption.** Stage 2 runs only when `!(cur && mine)`; a live holder is refused to everyone by stage 1; the
  renewal/rotation branch and the heartbeat never read CI runners. A CI job waits for the holder's release.
- **#550 re-entry.** A nested run under a LIVE token never reaches `decideAcquire`, so it runs whatever CI waits: it is
  the live holder's own job. `--ci` joins `LEASE_ONLY_FLAGS` ("does not apply" when nested).
- **#550 `--wait 0`.** A non-CI zero-wait run refused `ci-waiting` creates no waiter. `--ci` forbids `--wait 0`.
- **`--priority high`.** Unchanged: same repo only, consulted after `ciPrecedence` returns null; a CI grant skips it.
- **Windows / announce.** Unchanged: CI precedence governs acquiring the SLOT only. A window another repo announces still
  blocks CI (admission), and then CI holds nothing back.
- **Older checkouts** ignore `ci` and are not held back: the rule takes effect per checkout running this version, like
  every queue rule (`lease.md` §Older checkouts).

### D7 — Capacity and sustained CI

- An entry holds at most `maxRunners` (10) runners. A CI runner is never evicted for a non-CI one; when the entry is full
  of CI runners, the new CI run is not recorded (the existing contract: the entry turns `pidless`), so it holds nothing
  back and orders at `now` on its own attempts. The status travels as data: `waitRefusal` checks, after `openWait`, whether a `ci` request's
  runner is in its entry and adds `ciUnrecorded: true` to the refusal; `runUnderLease` logs "not recorded as a waiting CI
  job: the entry is full, so it holds nothing back" on the FIRST such refusal of the run (not every poll), so it is
  visible, not silent. Ten concurrent CI jobs on one developer machine is outside the use case
  (a self-hosted runner runs one job at a time).
- A continuous stream of CI jobs can keep local fresh grants refused indefinitely. That is the requirement (CI first on
  a shared host), accepted, and bounded in practice by the runner count (one job at a time per runner). It is visible:
  every CI grant journals `basis: ci`, every held-back run is refused `ci-waiting` naming the CI job, and `lease status`
  marks CI runners; the operator's remedy is the CI's own concurrency setting.

## 6. Sustainability Notes

The admission predicate is reused, not copied. `ciPrecedence` is pure over clock + probe like its siblings. The
trade-off is explicit: CI preempts nothing, so a long local job already holding the slot still delays CI by its length.

## 7. File-Level Plan

- `scripts/lib/fleet/lease-model.mjs` (modify): `RunnerSchema.ci`; `withRunner` writes `ci`, eviction guard.
- `scripts/lib/fleet/lease-turns.mjs` (modify): `ciPrecedence`.
- `scripts/lib/fleet/lease.mjs` (modify): validation of `ci`; stage 2a call; `ci` basis excluded from turn start; status text.
- `scripts/lib/fleet/lease-run.mjs` (modify): `ci` option into the request; `ci-waiting` retryable.
- `scripts/lib/fleet/lease-cmd.mjs` (modify): `--ci` allowed on `run`, requires `--wait >= 1`, in `LEASE_ONLY_FLAGS`.
- `scripts/lib/fleet/argv.mjs` (modify): `--ci` in the lease bool list.
- `tests/fleet-lease-ci-holdback.test.mjs` (create): the decision tests below.
- `tests/fleet-lease-run-cli.test.mjs` (modify): CLI `--ci` argument errors + the did-not-run outcome.
- `skills/fleet/references/lease.md`, `skills/fleet/references/lease-run.md` (modify) + regenerated `.claude/skills/**`.

### 7b. Implementation Phases

1. Model + rule + decision (lease-model, lease-turns, lease) with `tests/fleet-lease-ci-holdback.test.mjs`.
2. Runner + CLI (lease-run, lease-cmd, argv) with the CLI tests.
3. Docs + `npm run skills:regenerate`.

Close-out: `npm run skills:regenerate`, `npm run skills:check`, `npm run skills:size:gate`.

## 8. Risk & Trade-off Register

| Risk | Mitigation |
|---|---|
| A CI job that waits but never takes the slot starves local runs | "can go" predicate + CI always grantable on its next poll; reaping at 10 min; bounded `--wait` |
| Two CI jobs (two repos) starve each other | CI-only oldest-first order inside `ciPrecedence` |
| A developer marks a local run `--ci` to jump the queue | cooperative by design (like `--priority`); the flag is visible in `lease status` and the journal (`basis: ci`) |
| CI held up by a long local holder | accepted: no preemption, by requirement |

## 9. Testing Strategy (tests land in the same commit, each with a positive control)

Pure decision tests on `decideAcquire` with a fake clock and probe:
1. A CI runner from repo X waiting makes repo Y's fresh grant refuse `ci-waiting` — control: the same lease with the CI
   runner's `ci` removed grants Y.
2. A non-CI high-priority runner still affects the SAME repo only — control: a normal run of that repo is refused
   `priority`; a normal run of another repo is granted.
3. A dead CI waiter stops blocking after its bound — pid dead in scope: granted at once; other scope: refused before
   `runnerStaleMs`, granted after (control: the refusal before the bound).
4. A live holder is never preempted — a live slot held by Y: the CI request is refused `held`; Y's token renewal is
   granted with a CI runner waiting (control: the CI is granted once Y releases).
5. CI is granted ahead of an older waiting non-CI repo and an incumbent turn, basis `ci`, no turn started.
6. Two CI runners (two repos, and two in ONE repo): the earlier goes first; a fresh CI request orders behind a recorded one;
   ties are deterministic; serving one keeps its sibling's runner and `since` (D3a). A saturated lease (20 x 10) decides correctly.
   A refused `ci: false` runner persists no `ci` key and the lease re-parses. A full entry of 10 CI runners: the 11th
   CI run's refusal carries `ciUnrecorded` and `runUnderLease` logs it once (control: a recorded CI run's refusal has none).
   `ci` absent / `false` / `true` / `'yes'` at acquire, renewal and runner boundaries: valid, valid, valid-on-runner-only, refused. 7. `CI=true` in env without `--ci` holds nothing back (CLI). 8. `--ci`
without `--wait` is exit 2, and `runUnderLease({ci: true})` with waitMin 0 / missing / 1.5 is `bad-request` (control:
waitMin 1 proceeds); a held-back `lease run --wait 0` exits 75 with `code: ci-waiting` in the outcome file.

## Audit trail

- /audit-plan: GPT 3 rounds (R1 H3 M3, R2 H2 M1, R3 H0 M2), 11/11 findings accepted and folded in (acceptance 100% each
  round); stopped at the 3-round default with R3 at H0. Gemini final gate round 1: APPROVE (gate `approve`, 0 blocking, 0 debt).
- /audit-code: GPT 6 rounds (R1 H6 M5 L1, R2 H1 M1, R3 H2 M2, R4 H3 M1, R5 H0 M1, R6 H0 M0 L0), converged at R5-R6.
  Fixed: CI evicts any non-CI runner (never a CI one); `ci` with `queueOnRefusal: false` refused; only a CI request owns a
  matching CI runner; total CI order includes pid scope; an in-process identity reservation (taken after re-entry is decided,
  keyed by the lease store's real path) refuses a CI run sharing (repo, holder, pid) with another run of the same process.
  Overruled on deliberation: keeping an entry for `pidless` alone (a phantom head would block other repos for 15 min).
  Compromise: older checkouts are not held back (no schema bump; lease.md says every repo on the machine must re-sync).
  Gemini final gate: round 1 APPROVE (Code: PARTIAL), round 2 `--batch` APPROVE, gate `approve`, Code: FULL.
