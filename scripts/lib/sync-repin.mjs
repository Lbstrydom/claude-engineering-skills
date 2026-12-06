/**
 * @fileoverview Pure planning for `sync-repin.mjs` — the consumer-runnable remedy for a STRANDED manifest entry
 * (137f312d): the gitignored `scripts/.sync-manifest.json` holds the hash of bytes a sync once wrote, but the file on disk
 * is the default branch's (the sync's PR was closed, never merged, or a checkout was restored), so every later sync reads
 * `disk != base` and refuses it as a consumer edit, permanently.
 *
 * A path is re-pinned ONLY when BOTH hold: disk == the default-branch blob (nothing the consumer typed can be lost) AND the
 * manifest != disk (there is something to fix). Everything else is REFUSED with a named reason — never pinned, never
 * skipped silently — so a real hand edit can never be laundered into the manifest as "sync-owned".
 *
 * @module scripts/lib/sync-repin
 */

/** Refusal reasons, one per way a path fails the two-part test. */
export const REPIN_REFUSAL = Object.freeze({
  NOT_IN_MANIFEST: 'not-in-manifest',
  DISK_MISSING: 'disk-missing',
  NOT_ON_REF: 'not-on-ref',
  DISK_DIFFERS_FROM_REF: 'disk-differs-from-ref',
  ALREADY_PINNED: 'already-pinned',
});

/**
 * @param {{
 *   manifestFiles: Record<string, string>,
 *   paths: string[]|null,                  explicit paths, or null = every manifest entry whose hash differs from disk
 *   diskHash: (rel: string) => string|null,   null = no file on disk
 *   refHash: (rel: string) => string|string[]|null,    null = the path is not on the default-branch ref; an array = every byte form accepted as "the ref's"
 * }} input
 * @returns {{pin: Array<{rel: string, from: string, to: string}>, refused: Array<{rel: string, reason: string}>}}
 */
export function planRepin({ manifestFiles, paths, diskHash, refHash }) {
  const pin = [];
  const refused = [];
  const explicit = paths !== null;
  const candidates = explicit ? [...new Set(paths.map((p) => p.replaceAll('\\', '/')))].sort() : Object.keys(manifestFiles).sort();
  for (const rel of candidates) {
    const base = manifestFiles[rel];
    if (base === undefined) { refused.push({ rel, reason: REPIN_REFUSAL.NOT_IN_MANIFEST }); continue; }
    const disk = diskHash(rel);
    if (disk === null) { refused.push({ rel, reason: REPIN_REFUSAL.DISK_MISSING }); continue; }
    if (disk === base) {
      // Scanning every entry, an in-sync path is the normal case and not worth a line; an EXPLICIT path that needs nothing is
      // refused so a caller who named it learns it was never stranded.
      if (explicit) refused.push({ rel, reason: REPIN_REFUSAL.ALREADY_PINNED });
      continue;
    }
    const ref = refHash(rel);
    if (ref === null) { refused.push({ rel, reason: REPIN_REFUSAL.NOT_ON_REF }); continue; }
    // `ref` is one hash or the accepted set (the blob as stored, and as a CRLF checkout holds it: Windows autocrlf).
    if (![].concat(ref).includes(disk)) { refused.push({ rel, reason: REPIN_REFUSAL.DISK_DIFFERS_FROM_REF }); continue; }
    pin.push({ rel, from: base, to: disk });
  }
  return { pin, refused };
}

/** The label the consumer-adoption runbook requires on a workaround, written into the manifest's `_notes`. */
export const repinNote = (n, ref, isoDate) => `TEMP - pending upstream fix: re-pinned ${n} stranded path(s) to ${ref} bytes on ${isoDate} (sync-repin.mjs)`;
