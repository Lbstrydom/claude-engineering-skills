/**
 * @fileoverview The two writes a sync makes around its payload that used to be
 * best-effort or snapshot-based (debts: journal-precondition, stale managed block).
 *
 *   1. `beginJournal` — the in-progress journal is the ONLY ownership record of a
 *      first sync that dies mid-way (no manifest yet). A failed journal write was
 *      logged and the payload writes went ahead anyway, so a crash left files nobody
 *      owned. The journal is therefore a PRECONDITION: the caller aborts the target
 *      before any payload write unless this returns ok.
 *   2. `applyManagedBlock` — `.gitignore` / `.gitattributes` content was computed at
 *      preflight and written much later from that snapshot, overwriting any edit the
 *      consumer (or a concurrent session) made in between. The block is recomputed
 *      from a FRESH read at write time; preflight keeps its job of failing fast.
 *
 * Both take their I/O as seams so they test without a filesystem.
 */
import { updateManagedBlock } from './sync-gitignore.mjs';

/**
 * @param {{write: (text: string) => void, destinations: string[], now?: () => Date}} a
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function beginJournal({ write, destinations, now = () => new Date() }) {
  try {
    write(JSON.stringify({ startedAt: now().toISOString(), destinations }, null, 2) + '\n');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 100) };
  }
}

/**
 * Re-read, recompute and write one managed block.
 *
 * @param {{read: () => {state: string, content?: string, message?: string},
 *          write: (text: string) => void, lines: string[]}} a
 * @returns {{ok: true, action: 'create'|'replace'|'noop'} | {ok: false, error: string}}
 */
export function applyManagedBlock({ read, write, lines }) {
  const fresh = read();
  // Only ABSENT means "no file"; an existing file we cannot read must never be rebuilt from nothing.
  if (fresh.state !== 'present' && fresh.state !== 'absent') {
    return { ok: false, error: `unusable at write time (${fresh.state}${fresh.message ? `: ${fresh.message}` : ''}); not rewritten` };
  }
  const next = updateManagedBlock(fresh.state === 'present' ? fresh.content : null, lines);
  if (next.action === 'abort') return { ok: false, error: next.error };
  if (next.action === 'noop') return { ok: true, action: 'noop' };
  try { write(next.content); } catch (err) { return { ok: false, error: String(err?.message ?? err).slice(0, 120) }; }
  return { ok: true, action: next.action };
}
