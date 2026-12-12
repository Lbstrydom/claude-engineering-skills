/**
 * @fileoverview Small pure formatting and time helpers the fleet modules each kept a private copy of
 * (docs/plans/drift-backlog-burndown.md Phase 7). One definition each; behaviour is unchanged from the copies they replace
 * and pinned by tests/fleet-format.test.mjs.
 *
 * @module scripts/lib/fleet/format
 */

/** First 12 characters of an id/oid, `?` for a missing one. */
export const short = (o) => String(o ?? '?').slice(0, 12);

/** `plural(1, 'run')` is `1 run`; `plural(2, 'run')` is `2 runs`; an irregular plural is the third argument. */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Epoch ms from a Date, a number, or (anything else) the current time. */
export const toMs = (now) => (now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.now());

/** ISO string for the same input `toMs` takes. */
export const iso = (now) => new Date(toMs(now)).toISOString();

/** The current time as an ISO string. */
export const nowIso = () => new Date().toISOString();

/** `12m` under 90 minutes (never `0m`), else whole hours. */
export const ageText = (ms) => (ms < 90 * 60 * 1000 ? `${Math.max(1, Math.round(ms / 60000))}m` : `${Math.round(ms / 3600000)}h`);
