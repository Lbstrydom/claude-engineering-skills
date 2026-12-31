/**
 * @fileoverview `fleet watch`: what needs the coordinator now, and (with `--after`) a wait until something NEW does.
 * For hosts that do not tell a coordinator when a worker ends a turn (docs/plans/vscode-coordinator-pulse.md).
 *
 * Read-only over the registry: no lock, no git, no network, no model. The cursor is the SET of items already shown, as
 * short hashes, compared by identity and never by time: a record can be written after the coordinator's last read and
 * still carry an older stamp (`ready` stamps the time the command started).
 *
 * @module scripts/lib/fleet/watch
 */
import crypto from 'node:crypto';
import { ArgvError } from '../cli-io.mjs';
import { cancellableSleep } from './lease-run.mjs';
import { isTerminalState } from './overlap.mjs';
import { readSessions } from './registry.mjs';
import { failed, ok, refused } from './result.mjs';
import { renderCommand } from './shell-quote.mjs';

export const POLL_MS = 10_000;
/** Without `--id` a launch may not have claimed yet, so "no live claim" must last this long before it means idle. */
export const IDLE_QUIET_MS = 10 * 60_000;
export const FINISHED_WINDOW_MS = 24 * 3_600_000;
export const DEFAULT_MINUTES = 60;
export const MAX_MINUTES = 240;
/** A named worker with no record after this long most likely stopped before it claimed. */
export const UNREGISTERED_GRACE_MS = 5 * 60_000;
const BAD_POLLS = 3;
/** `ci`, `train` and `external` waits have their own signals. */
const WAITS_SHOWN = new Set(['session', 'human']);
// `p<key>-<seconds>` = a named id with no record, and when it was first seen so.
const CURSOR_RE = /^w1(\.[0-9a-f]{12}|\.p[0-9a-f]{12}-[0-9]+)*$/;

const keyOf = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);

/** @returns {Set<string>} the item keys a cursor holds. A malformed cursor is a usage error, never an empty one. */
export function parseCursor(cursor) {
  if (!CURSOR_RE.test(cursor)) throw new ArgvError(`fleet watch: --after ${JSON.stringify(cursor)} is not a cursor this command printed; run it without --after to get one`);
  return new Set(cursor.split('.').slice(1).filter((t) => !t.startsWith('p')));
}

/** @returns {Map<string, number>} item key → epoch ms a pending id was first seen. */
const pendingSince = (cursor) => new Map(cursor.split('.').slice(1).filter((t) => t.startsWith('p'))
  .map((t) => t.slice(1).split('-')).map(([key, seconds]) => [key, Number(seconds) * 1000]));

export const formatCursor = (items, since = new Map()) => ['w1', ...new Set(items.map((i) => i.key)),
  ...[...since].map(([key, ms]) => `p${key}-${Math.floor(ms / 1000)}`)].join('.');

/**
 * PURE. What needs the coordinator now.
 * @param {object[]} sessions registry records
 * @param {{now: number, ids?: string[], cursor?: Set<string>|null}} opts `ids` narrows items and the idle test
 * @returns {{items: object[], fresh: object[], live: string[], silent: string[], pending: string[]}} `silent` = unfinished
 *   but past their lease (a slow worker can still turn ready, so a NAMED one keeps the watch open); `fresh` = items the cursor does not hold;
 *   `pending` = named ids with no record yet
 */
export function attention(sessions, { now, ids = [], cursor = null }) {
  const wanted = ids.length ? new Set(ids) : null;
  const items = [];
  const live = [];
  const silent = [];
  for (const s of sessions) {
    if (wanted && !wanted.has(s.id)) continue;
    const add = (kind, identity, extra) => items.push({ kind, id: s.id, key: keyOf([kind, s.id, ...identity]), ...extra });
    if (isTerminalState(s.state)) {
      if (now - Date.parse(s.updatedAt) <= FINISHED_WINDOW_MS) add('finished', [s.gen], { state: s.state });
      continue;
    }
    if (s.state === 'ready') add('ready', [s.gen, s.ready?.oid ?? null], { oid: s.ready?.oid ?? null });
    for (const w of s.waitingOn) {
      if (WAITS_SHOWN.has(w.kind)) add('waiting', [w.kind, w.ref, w.since], { on: `${w.kind}:${w.ref}`, since: w.since, note: w.note ?? null });
    }
    if (Date.parse(s.leaseExpiresAt) > now) live.push(s.id);
    else {
      silent.push(s.id);
      add('lease', [s.leaseExpiresAt], { leaseExpiresAt: s.leaseExpiresAt });
    }
  }
  const known = new Set(sessions.map((s) => s.id));
  const pending = ids.filter((id) => !known.has(id));
  return { items, fresh: cursor ? items.filter((i) => !cursor.has(i.key)) : items, live, silent, pending };
}

/** Nobody left to wait for. Unnamed stale records do not count: a registry keeps old ones nobody will ever finish. */
const nobodyLeft = (a, ids) => a.live.length === 0 && a.pending.length === 0 && (ids.length === 0 || a.silent.length === 0);

function describe(item) {
  switch (item.kind) {
    case 'ready': return `ready          ${item.id} @ ${String(item.oid).slice(0, 12)}`;
    case 'waiting': return `waiting        ${item.id} on ${item.on} since ${item.since}${item.note ? ` (${item.note})` : ''}`;
    case 'lease': return `lease ran out  ${item.id} at ${item.leaseExpiresAt}`;
    case 'unregistered': return `never registered  ${item.id}: no claim yet; look at that worker (it may have stopped before \`claim\`)`;
    default: return `finished       ${item.id} (${item.state})`;
  }
}

function minutesFrom(raw) {
  if (raw === undefined) return DEFAULT_MINUTES;
  const n = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= MAX_MINUTES)) throw new ArgvError(`fleet watch: --minutes must be a whole number from 1 to ${MAX_MINUTES} (got ${JSON.stringify(raw)})`);
  return n;
}

/**
 * `fleet watch [--after <cursor>] [--id <worker>]… [--minutes <n>]`.
 * Without `--after` it reports and returns at once (using `ctx.now`); with it, it polls on the injected clock.
 * @param {{dir: string, env: object, now: Date, cmd: string}} ctx
 * @param {Record<string, any>} flags
 * @param {{clock?: () => number, sleep?: (ms: number) => Promise<void>, read?: typeof readSessions}} [deps]
 */
export async function cmdWatch(ctx, flags, { clock = Date.now, sleep = cancellableSleep, read = readSessions } = {}) {
  const ids = [...new Set(flags['--id'] ?? [])];
  if (ids.some((id) => id.trim() === '')) throw new ArgvError('fleet watch: --id must not be empty');
  const minutes = minutesFrom(flags['--minutes']);
  const cursor = flags['--after'] === undefined ? null : parseCursor(flags['--after']);
  const waiting = cursor !== null;
  const claudeShell = Boolean(ctx.env.CLAUDECODE);
  if (waiting && claudeShell) {
    return refused(`this is a Claude Code shell (CLAUDECODE is set), where a woken turn may not be shown, so no background wait is allowed; read without --after instead: ${ctx.cmd} watch. A VS Code terminal can inherit the variable when VS Code was started from a Claude Code shell: if so, close VS Code fully and start it from the desktop or an ordinary terminal`);
  }

  const nextCommand = (next) => {
    const args = ['watch'];
    // A Claude Code shell refuses the waiting form, so it is never told to run it.
    if (!claudeShell) args.push('--after', next);
    for (const id of ids) args.push('--id', id);
    if (flags['--minutes'] !== undefined) args.push('--minutes', String(minutes));
    if (flags['--json']) args.push('--json');
    return `${ctx.cmd} ${renderCommand(args)}`;
  };

  const report = (outcome, a) => {
    const shown = new Set(a.items.map((i) => i.key));
    const since = new Map(a.pending.map((id) => keyOf(['unregistered', id])).filter((key) => !shown.has(key))
      .map((key) => [key, firstSeen.get(key) ?? (waiting ? started : ctx.now.getTime())]));
    const next = formatCursor(a.items, since);
    const command = nextCommand(next);
    const fresh = new Set(a.fresh);
    const nobody = nobodyLeft(a, ids);
    const lines = [`watch: ${outcome}`,
      ...a.items.map((i) => `  ${waiting && fresh.has(i) ? 'NEW ' : '    '}${describe(i)}`),
      ...(a.items.length ? [] : ['  nothing needs the coordinator']),
      ...a.pending.map((id) => `  no record yet: ${id}`),
      ...(a.live.length ? [`live: ${a.live.join(', ')}`] : []),
      ...(nobody ? [ids.length ? 'every named worker is finished: arm no watch'
        : 'no live worker: arm no watch, unless you launched one that has not claimed yet; then name it with --id'] : []),
      `cursor: ${next}`,
      `next: ${command}`];
    return ok({ outcome, cursor: next, items: a.items, fresh: a.fresh, live: a.live, silent: a.silent, pending: a.pending, command, text: lines.join('\n') });
  };

  const started = waiting ? clock() : 0;
  const deadline = waiting ? started + minutes * 60_000 : 0;
  const firstSeen = waiting ? pendingSince(flags['--after']) : new Map();
  let badPolls = 0;
  let quietSince = null;
  for (;;) {
    const now = waiting ? clock() : ctx.now.getTime();
    const registry = read(ctx.dir);
    if (registry.complete) {
      badPolls = 0;
      const a = attention(registry.sessions, { now, ids, cursor });
      if (!waiting) return report('snapshot', a);
      // A worker that never claims leaves no record to change, so its absence becomes an item after the grace.
      for (const id of a.pending) {
        const item = { kind: 'unregistered', id, key: keyOf(['unregistered', id]) };
        const seen = cursor.has(item.key);
        if (!firstSeen.has(item.key)) firstSeen.set(item.key, now);
        if (!seen && now - firstSeen.get(item.key) < UNREGISTERED_GRACE_MS) continue;
        a.items.push(item);
        if (!seen) a.fresh.push(item);
      }
      // A new item wins over idle and over the time limit.
      if (a.fresh.length) return report('changed', a);
      const nobody = nobodyLeft(a, ids);
      quietSince = nobody ? (quietSince ?? now) : null;
      if (nobody && (ids.length || now - quietSince >= IDLE_QUIET_MS)) return report('idle', a);
      if (now >= deadline) return report('limit', a);
    } else {
      badPolls += 1;
      if (!waiting || badPolls >= BAD_POLLS) {
        const bad = registry.invalid.map((i) => `${i.file}: ${i.reason}`).join('; ');
        return failed(`the registry cannot be read completely${waiting ? ` on ${BAD_POLLS} polls in a row: no longer watching` : ''} (${bad}); ${ctx.cmd} repair --quarantine <file> moves a bad record aside`,
          { invalid: registry.invalid });
      }
    }
    await sleep(now < deadline ? Math.min(POLL_MS, deadline - now) : POLL_MS);
  }
}
