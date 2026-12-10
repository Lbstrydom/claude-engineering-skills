/**
 * @fileoverview Pure settle logic for the paint capture (wine report `1f91afb9`).
 * The browser half (a style fingerprint sampler) lives in extract.mjs; this module
 * only decides, from a sequence of fingerprints, whether the page has stopped moving.
 * A page that never stops moving, or that moved between the settle and the style
 * read, is UNVERIFIED — its capture is excluded, never a source of findings.
 *
 * @module scripts/lib/visual/capture-settle
 */

/** Consecutive equal fingerprints required before a page counts as settled. */
export const STABLE_SAMPLES = 2;
/** Gap between fingerprint samples (ms). */
export const SAMPLE_INTERVAL_MS = 60;
/** Default budget for the whole settle barrier (ms). */
export const DEFAULT_SETTLE_MS = 4000;
/** The fingerprint must also hold for at least this long (ms): two samples 60ms apart cannot
 *  tell a settled page from one between two timers. Late work beyond this quiet window is the
 *  residual the post-read fingerprint check backstops. */
export const MIN_STABLE_MS = 300;

/**
 * Feed fingerprints (with a timestamp) one at a time; `settled` flips true after STABLE_SAMPLES
 * equal in a row spanning at least MIN_STABLE_MS.
 * @param {{stableNeeded?:number}} [opts]
 * @returns {{push:(fp:string)=>boolean, readonly settled:boolean, readonly last:string|null, readonly samples:number}}
 */
export function createSettleTracker({ stableNeeded = STABLE_SAMPLES, minStableMs = MIN_STABLE_MS } = {}) {
  let last = null;
  let run = 0;
  let samples = 0;
  let since = 0;
  let lastAt = 0;
  const ok = () => run >= stableNeeded && lastAt - since >= minStableMs;
  return {
    push(fp, now = 0) {
      samples++;
      if (typeof fp === 'string' && fp === last) run++; else { run = 1; since = now; }
      last = fp;
      lastAt = now;
      return ok();
    },
    get settled() { return ok(); },
    get last() { return last; },
    get samples() { return samples; },
  };
}

/**
 * Verdict for a capture: it is trustworthy only if the barrier settled AND the
 * fingerprint read after the style collection equals the settled one.
 * @param {{settled:boolean, fingerprint:string|null, samples:number}} settle
 * @param {string|null} postFingerprint
 * @returns {{ok:true}|{ok:false, reason:string}}
 */
export function captureVerdict(settle, postFingerprint) {
  if (!settle || !settle.settled) {
    return { ok: false, reason: `${settle?.missingStylesheets?.length ? `stylesheet not applied (${settle.missingStylesheets.join(', ')}); ` : ''}styles/DOM never settled within the settle budget (${settle?.samples ?? 0} samples) - capture marked unverified, no findings emitted from it` };
  }
  if (postFingerprint == null || postFingerprint !== settle.fingerprint) {
    return { ok: false, reason: 'the page changed while styles were being read (fingerprint differs before vs after the capture) - capture marked unverified, no findings emitted from it' };
  }
  return { ok: true };
}
