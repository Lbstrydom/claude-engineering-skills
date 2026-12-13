/**
 * @fileoverview Turns when several repos wait for the machine lease (plan docs/plans/fleet-lease-turns-and-journal.md D6,
 * the user's 2026-10-14 policy: ~60-minute batched turns, the longest-waiting repo next, a repo's own CI windows count
 * as its time). Pure over an injected clock and pid probe; the CLI and the decisions in `lease.mjs` call it.
 *
 * Call graph (acyclic by design, audit R2 H1): a decision calls `settleQueue` first, then `admissionCheck` (the
 * side-effect-free non-turn question, in `lease-model.mjs`), then `turnRule`. `settleQueue` and `turnRule` ask
 * `admissionCheck`; `admissionCheck` imports nothing that settles.
 *
 * COOPERATIVE: nothing here enforces anything. Waiting is recorded by a refused `acquire` (or `lease wait`), and a
 * repo that asks out of turn is told whose turn it is, not stopped.
 *
 * @module scripts/lib/fleet/lease-turns
 */
import {
  LIMITS, admissionCheck, appendJournal, ciRunningOf, hostBusyOf, classifyHeavy, conflictingWindows, defaultProbe, hhmmOf, ms, reapRunners, sameRunner, uniqueEpisode, waitEndedEntry,
} from './lease-model.mjs';
import { holdsSlot, reapDormant, slotRecords } from './lease-slots.mjs';
import { compareCodeUnits } from '../text-normalize.mjs';

export const turnMinOf = (lease) => lease.turnMin ?? LIMITS.defaultTurnMin;

/**
 * When did the turn's repo last stop using the machine, and is it using it now? A release, and the end of any of the
 * repo's OWN windows (a CI run or a scheduled run counts as its heavy time), both restart the between-jobs clock; a
 * window still running means it is busy. `null` `lastBusy` means nothing has ended yet.
 */
function busyOf(lease, turn, now) {
  let lastBusy = turn.lastReleasedAt ? ms(turn.lastReleasedAt) : null;
  let busy = false;
  for (const w of lease.windows) {
    if (w.repoKey !== turn.repoKey || ms(w.from) > now.getTime()) continue;
    if (now.getTime() < ms(w.until)) busy = true;
    else lastBusy = Math.max(lastBusy ?? 0, ms(w.until));
  }
  return { busy, lastBusy };
}

/** Is `repoKey`'s turn active at `now`? It never outlives `endsAt`; between jobs it holds for `batchGapMs`, and never while the repo's own window runs. */
export function turnActive(lease, repoKey, now) {
  const t = lease.turn;
  if (!t || t.repoKey !== repoKey) return false;
  if (now.getTime() >= ms(t.endsAt)) return false;
  const { busy, lastBusy } = busyOf(lease, t, now);
  if (busy) return true;
  return lastBusy === null || now.getTime() - lastBusy <= LIMITS.batchGapMs;
}

const bySince = (a, b) => ms(a.since) - ms(b.since) || (a.repoKey < b.repoKey ? -1 : 1);
const turnEntry = (kind, t, now, extra = {}) => ({ at: now.toISOString(), kind, by: 'settle', repoKey: t.repoKey, turn: { repo: t.repo, startedAt: t.startedAt, endsAt: t.endsAt }, ...extra });

/** End the turn (journal why) - `reason`: expiry | idle | yield | handover. */
export function endTurn(lease, reason, now, by = 'settle') {
  if (!lease.turn) return lease;
  const { turn, ...rest } = lease;
  return appendJournal(rest, { ...turnEntry('turn-ended', turn, now, { reason }), by });
}

const withoutWorkGone = (lease, repoKey) => {
  if (!lease.workGone?.some((m) => m.repoKey === repoKey)) return lease;
  const { workGone, ...rest } = lease;
  const left = workGone.filter((m) => m.repoKey !== repoKey);
  return left.length ? { ...rest, workGone: left } : rest;
};
/** A new job of the repo: what was recorded as gone is no longer all of its work. */
export const cancelWorkGone = withoutWorkGone;

const holdsOrDormant = (lease, repoKey) => holdsSlot(lease, repoKey) || (lease.dormant ?? []).some((d) => d.repoKey === repoKey);
const hasWaiter = (lease, repoKey) => (lease.waiters ?? []).some((w) => w.repoKey === repoKey);
const runningCi = (lease, repoKey, now) => (lease.windows ?? []).filter((w) => w.repoKey === repoKey && w.kind === 'ci' && ms(w.from) <= now.getTime() && ms(w.until) > now.getTime());
/** Is there a turn or an unexpired CI window of this repo left to end? */
const standingFor = (lease, repoKey, now) => lease.turn?.repoKey === repoKey || (lease.windows ?? []).some((w) => w.repoKey === repoKey && w.kind === 'ci' && ms(w.until) > now.getTime());

/** End the turn and (with `clearCi`) the CI windows already running at `asOf`. No guards: the callers own them. */
function applyWorkGone(lease, repoKey, now, { clearCi, asOf = now }, by) {
  const mine = runningCi(lease, repoKey, now).filter((w) => ms(w.from) <= asOf.getTime());
  let next = lease;
  let windowsCleared = 0;
  const windowsKept = clearCi ? 0 : mine.length;
  if (clearCi && mine.length) {
    next = { ...next, windows: next.windows.filter((w) => !mine.includes(w)) };
    for (const w of mine) {
      next = appendJournal(next, { at: now.toISOString(), kind: 'window-cleared', by, repoKey, window: { id: w.id, kind: w.kind, repo: w.repo, from: w.from, until: w.until }, ownRepo: true, reason: 'work-gone' });
    }
    windowsCleared = mine.length;
  }
  const turnEnded = Boolean(next.turn && next.turn.repoKey === repoKey);
  if (turnEnded) next = endTurn(next, 'work-gone', now, by);
  return { lease: next, turnEnded, windowsCleared, windowsKept };
}

/**
 * The work a repo's turn (and CI windows) served is gone (its last session was retired): end the turn and, when `clearCi`
 * (merged evidence), clear the repo's own RUNNING CI windows (started, not expired; a future one is a reservation, not this work).
 * While the repo holds the slot nothing ends yet: the fact is recorded as `lease.workGone` and `settleQueue` applies it once
 * the slot is freed (a new job cancels it). With a waiter a sibling job still exists, so nothing is recorded. The two effects
 * are independent: a window is cleared even when the turn already expired, and the turn ends even when no window needs
 * clearing. Never touches another repo's turn or windows.
 * @returns {{lease: object, turnEnded: boolean, windowsCleared: number, windowsKept: number, deferred?: 'holds-slot'|'waiter'}} `lease` is the SAME object when nothing applied or was recorded; `deferred` says a turn or CI window was left because a job of this repo still exists; `windowsKept` counts the running CI windows left because `clearCi` was off.
 */
export function endTurnWorkGone(lease, repoKey, now, { clearCi = false } = {}, by = 'work-gone') {
  const none = { lease, turnEnded: false, windowsCleared: 0, windowsKept: 0 };
  // Deferred, not moot: only say so when there is something of this repo's left standing (a turn or a CI window).
  const standing = standingFor(lease, repoKey, now);
  if (holdsOrDormant(lease, repoKey)) {
    if (!standing) return none;
    const prior = lease.workGone?.find((m) => m.repoKey === repoKey);
    // A re-run keeps the FIRST moment: a CI window started since then was not running when the work was retired.
    const mark = { repoKey, at: prior?.at ?? now.toISOString(), clearCi: clearCi || prior?.clearCi === true };
    const rest = withoutWorkGone(lease, repoKey);
    const windowsKept = mark.clearCi ? 0 : runningCi(lease, repoKey, now).length;
    return { ...none, lease: { ...rest, workGone: [...(rest.workGone ?? []), mark] }, windowsKept, deferred: 'holds-slot' };
  }
  if (hasWaiter(lease, repoKey)) return standing ? { ...none, deferred: 'waiter' } : none;
  const base = withoutWorkGone(lease, repoKey);
  const r = applyWorkGone(base, repoKey, now, { clearCi }, by);
  return r.lease === lease ? { ...none, windowsKept: r.windowsKept } : r;
}

/** Apply each recorded `workGone` whose repo no longer has a job; drop one a newer turn or an empty standing made moot. */
function settleWorkGone(lease, now) {
  let next = lease;
  for (const m of lease.workGone ?? []) {
    if (!standingFor(next, m.repoKey, now) || (next.turn?.repoKey === m.repoKey && ms(next.turn.startedAt) > ms(m.at))) next = withoutWorkGone(next, m.repoKey);
    else if (!holdsOrDormant(next, m.repoKey) && !hasWaiter(next, m.repoKey)) {
      next = applyWorkGone(withoutWorkGone(next, m.repoKey), m.repoKey, now, { clearCi: m.clearCi, asOf: new Date(m.at) }, 'settle').lease;
    }
  }
  return next;
}

/** Start `req`'s repo's turn (ending another repo's first: a handover). */
export function startTurn(lease, req, now) {
  let next = lease;
  if (next.turn && next.turn.repoKey !== req.identity.repoKey) next = endTurn(next, 'handover', now, `${req.identity.holder}@${req.repo}`);
  const turn = { repoKey: req.identity.repoKey, repo: req.repo, startedAt: now.toISOString(), endsAt: new Date(now.getTime() + turnMinOf(lease) * 60_000).toISOString() };
  return appendJournal({ ...next, turn }, { ...turnEntry('turn-started', turn, now), by: `${req.identity.holder}@${req.repo}` });
}

const wouldFit = (lease, w, now, probe) => admissionCheck(lease, { repoKey: w.repoKey, holder: '-' }, w.forMin, now, probe).ok;

function settleTurn(lease, now, probe) {
  const t = lease.turn;
  if (!t) return lease;
  let cur = lease;
  let turn = t;
  // The turn's repo has no running job and nobody recorded a release (a crashed or forced job): start the between-jobs
  // clock. An EXPIRED lease is not proof the job stopped (#243 D4), so the slot's own classification decides: only a
  // dead recorded pid, or a slot nobody holds, counts. Expired-but-alive or unverifiable means the job may still run.
  if (!turn.lastReleasedAt) {
    const h = slotRecords(cur).find((r) => r.rec.repoKey === turn.repoKey)?.rec;
    let at = null;
    if (!h) at = cur.slotFreedAt && ms(cur.slotFreedAt) >= ms(turn.startedAt) ? cur.slotFreedAt : turn.startedAt;
    else if (classifyHeavy(h, now, probe).verdict === 'pid-dead') at = h.expiresAt;
    if (at !== null) {
      turn = { ...turn, lastReleasedAt: at };
      cur = { ...cur, turn };
    }
  }
  if (now.getTime() >= ms(turn.endsAt)) return endTurn(cur, 'expiry', now);
  const { busy, lastBusy } = busyOf(cur, turn, now);
  if (!busy && lastBusy !== null && now.getTime() - lastBusy > LIMITS.batchGapMs) return endTurn(cur, 'idle', now);
  return cur;
}

/**
 * Offer the slot to the first waiter that could take it NOW (the effective head: an older waiter blocked by a window does
 * not hold the queue), take every other offer back, and lapse an offered waiter that has been continuously able to go
 * and has not come. Eligibility is `admissionCheck`, and the history of it is `conflictingWindows` over the offer
 * interval - one scheduling policy asked about two intervals, not two policies.
 */
function settleOffers(lease, now, probe, depth = 0) {
  const waiters = lease.waiters ?? [];
  if (!waiters.length) return lease;
  const stamp0 = now.toISOString();
  const incumbent = (w) => lease.turn && lease.turn.repoKey !== w.repoKey && turnActive(lease, lease.turn.repoKey, now);
  const first = [...waiters].sort(bySince).find((w) => !incumbent(w) && wouldFit(lease, w, now, probe));
  let next = lease;
  const withdrawn = waiters.filter((w) => w !== first && w.offeredAt !== undefined);
  if (withdrawn.length) {
    next = { ...next, waiters: next.waiters.map((w) => { if (!withdrawn.includes(w)) return w; const { offeredAt, ...rest } = w; return rest; }) };
  }
  if (!first) return next;
  const set = (w) => ({ ...next, waiters: next.waiters.map((x) => (x.repoKey === first.repoKey ? w : x)) });
  if (first.offeredAt === undefined) {
    return appendJournal(set({ ...first, offeredAt: stamp0 }), { at: stamp0, kind: 'offered', by: 'settle', repoKey: first.repoKey, episode: first.episode ?? `${first.repoKey}@${first.since}` });
  }
  // Continuity: the offer holds only if the slot was not used and freed since, and no other repo's window (outside the gaps
  // granted to it) blocked it at any point since - otherwise it could not have gone, and the clock restarts.
  const offered = ms(first.offeredAt);
  const slotUsed = lease.slotFreedAt && ms(lease.slotFreedAt) > offered;
  // A same-host CI marker blocks every fresh non-CI grant (plan fleet-lease-ci-running-marker D5), like a window: while one is
  // honoured the head could not have gone, so the claim clock restarts - unless the head had ALREADY been able to go for the
  // whole claim period before the marker began, which then lapses as it always would. A marker whose start is unknown (an
  // unreadable or overflow entry: `startedAt` absent) is taken as blocking all along. Not for an entry with a waiting CI run: a
  // marker never holds a CI run back (stage 2a'). Every caller that mutates the lease passes a probe carrying markers.
  const marks = (first.runners ?? []).some((r) => r.ci) ? [] : ciRunningOf(probe, now);
  const markedOut = marks.some((m) => m.startedAt === undefined || ms(m.startedAt) - offered < LIMITS.claimMs);
  // A host measured saturated (plan fleet-lease-host-load-aware §2.2, Gemini G1) blocks every fresh grant like a marker: the
  // head could not have gone, so its claim clock restarts and a busy host never lapses it to the back of the queue.
  const blocked = conflictingWindows(lease, first.repoKey, new Date(offered), now).length > 0 || markedOut || hostBusyOf(probe) !== null;
  if (slotUsed || blocked) return set({ ...first, offeredAt: stamp0 });
  if (now.getTime() - offered < LIMITS.claimMs || depth > 0) return next;
  // Lapse: to the back, with a fresh waiting clock and a NEW episode.
  const episode = uniqueEpisode(lease, first.repoKey, stamp0);
  const back = { ...first, since: stamp0, episode, refusals: 0 };
  delete back.offeredAt; delete back.lastRefusal;
  let lapsed = appendJournal(set(back), waitEndedEntry(first, 'lapsed', now, 'settle'));
  lapsed = appendJournal(lapsed, { at: stamp0, kind: 'waiting', by: first.by, repoKey: first.repoKey, episode, opener: 'lapse', job: { forMin: first.forMin } });
  return settleOffers(lapsed, now, probe, depth + 1);
}

/**
 * The time-driven transitions, applied FIRST in every mutating decision (after the request validates, before it is
 * evaluated) and persisted even when the operation is then refused, because they are facts about time:
 * a waiting `lease run` whose pid is dead or that stopped polling is reaped (`reapRunners`); a waiter older than `maxWaitMs` expires; the turn ends on expiry or after `batchGapMs` between jobs; the first
 * waiter able to go is offered the slot or, after `claimMs` of continuous ability and not coming, lapses to the back.
 * Touches `waiters`, `turn`, `journal` and `workGone` - never the slot, and the windows only to apply a recorded
 * work-gone with merged evidence - and returns the SAME object when nothing changed.
 */
export function settleQueue(lease, now, probe = defaultProbe()) {
  let next = reapDormant(reapRunners(lease, now, probe), now, probe);
  const stale = (next.waiters ?? []).filter((w) => now.getTime() - ms(w.since) > LIMITS.maxWaitMs);
  if (stale.length) {
    next = { ...next, waiters: next.waiters.filter((w) => !stale.includes(w)) };
    for (const w of stale) next = appendJournal(next, waitEndedEntry(w, 'expired', now, 'settle'));
  }
  next = settleWorkGone(next, now);
  next = settleTurn(next, now, probe);
  next = settleOffers(next, now, probe);
  return next;
}

/**
 * The admission rule for a FRESH grant of the slot (a renewal of the running job is not a new job and skips it).
 * Order: a gap named for the repo; its own active turn; another repo's active turn (the incumbent has precedence over
 * the head); nobody else waiting; then the queue - the repo goes if it is the head, or if every repo that has waited
 * longer cannot take the slot right now (backfill), and is told whose turn it is otherwise.
 * @returns {{ok: true, basis: string} | {ok: false, reason: string, first: string}}
 */
export function turnRule(lease, req, now, probe, { namedGap = false, secondSlot = false } = {}) {
  const repoKey = req.identity.repoKey;
  const waiters = lease.waiters ?? [];
  if (namedGap) return { ok: true, basis: 'gap' };
  // The second slot is not the turn's: neither the in-turn privilege nor the incumbent's precedence applies, only the queue.
  if (!secondSlot && turnActive(lease, repoKey, now)) return { ok: true, basis: 'in-turn' };
  const t = lease.turn;
  if (!secondSlot && t && t.repoKey !== repoKey && waiters.length > 0 && turnActive(lease, t.repoKey, now)) {
    const { busy, lastBusy } = busyOf(lease, t, now);
    const between = !busy && lastBusy !== null ? ` (between jobs since ${hhmmOf(new Date(lastBusy))}; it keeps the slot for a ${Math.round(LIMITS.batchGapMs / 60_000)}-minute gap, then the queue moves)` : '';
    return { ok: false, first: t.repo, reason: `it is ${t.repo}'s turn until ${hhmmOf(new Date(t.endsAt))}${between}` };
  }
  const others = waiters.filter((w) => w.repoKey !== repoKey);
  if (!others.length) return { ok: true, basis: 'no-waiters' };
  const mine = waiters.find((w) => w.repoKey === repoKey);
  const mySince = mine ? ms(mine.since) : now.getTime();
  // A repo that is not waiting yet joins the BACK of the queue: everyone already waiting is ahead of it, even on a clock tick it
  // shares (a pinned test clock), so the tie-break by repoKey applies only between two repos that are both queued.
  const earlier = others.filter((w) => !mine || ms(w.since) < mySince || (ms(w.since) === mySince && w.repoKey < repoKey)).sort(bySince);
  if (!earlier.length) return { ok: true, basis: 'head' };
  // For the second slot an earlier waiter is judged as if the first were free: the held first slot refuses everyone, which
  // would make every newcomer a backfill. Its own repo, and a repo with a run already going, can never take slot 2.
  const canGo = secondSlot
    ? (w) => !holdsSlot(lease, w.repoKey) && !(lease.dormant ?? []).some((d) => d.repoKey === w.repoKey) && wouldFit({ ...lease, heavy: null }, w, now, probe)
    : (w) => wouldFit(lease, w, now, probe);
  const first = earlier.find(canGo);
  if (first) return { ok: false, first: first.repo, reason: `${first.repo} has waited since ${hhmmOf(new Date(first.since))} and goes first` };
  return { ok: true, basis: 'backfill' };
}

/** CI runners' total order: first refused attempt (`since`), then repoKey, holder, pid, pid scope. */
const ciOrder = (a, b) => ms(a.r.since) - ms(b.r.since) || compareCodeUnits(a.repoKey, b.repoKey) || compareCodeUnits(a.r.holder, b.r.holder) || a.r.pid - b.r.pid || compareCodeUnits(a.r.scope, b.r.scope);

/**
 * Same-host CI precedence (plan docs/plans/fleet-lease-ci-cross-repo-holdback.md D2): a stage of its own, consulted for a FRESH
 * grant only, before `turnRule` - a renewal never reads it, so a live job is never refused its extension (no preemption).
 * A CI runner (`lease run --ci`) on ANY repo's waiter entry - already settled, so reaped runners are gone - that could take the
 * slot now (`admissionCheck`, the predicate `wouldFit` uses) refuses every fresh grant to a non-CI request. A CI request is
 * ordered among CI runners only - oldest first, an unrecorded first attempt behind every recorded one - and is otherwise granted
 * ahead of the turn order: answering to `turnRule` would deadlock (CI refused `turn`, the head refused `ci-waiting`).
 * Bounded: at most maxWaiters x maxRunners admission checks, in memory.
 * @returns {null | {ok: true, basis: 'ci'} | {ok: false, reason: string, first: string}} null: no CI precedence applies
 */
export function ciPrecedence(lease, req, now, probe) {
  const { repoKey, holder } = req.identity;
  const ci = req.ci === true;
  const able = [];
  let own = null;
  for (const w of lease.waiters ?? []) {
    for (const r of w.runners ?? []) {
      if (!r.ci) continue;
      // Only a CI request has a place among CI runners: a non-CI request yields to EVERY CI runner that can go, even one
      // recorded under its own (holder, pid) - another invocation in the same process (audit R1 H3/H5).
      if (ci && w.repoKey === repoKey && sameRunner(r, holder, req.pid, probe.scope)) { own = r; continue; }
      if (admissionCheck(lease, { repoKey: w.repoKey, holder: r.holder }, r.forMin, now, probe).ok) able.push({ repoKey: w.repoKey, repo: w.repo, r });
    }
  }
  if (!ci && !able.length) return null;
  const me = own ? { repoKey, r: own } : null;
  const ahead = able.filter((x) => !me || ciOrder(x, me) < 0).sort(ciOrder);
  if (!ahead.length) return { ok: true, basis: 'ci' };
  const first = ahead[0];
  const why = `a CI job of ${first.repo} (${first.r.holder}, waiting since ${hhmmOf(new Date(first.r.since))}) goes first`;
  return { ok: false, first: first.repo, reason: ci ? why : `${why}: a waiting same-host CI job holds back every fresh heavy run` };
}
