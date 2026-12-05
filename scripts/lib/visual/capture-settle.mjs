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

/**
 * Feed fingerprints one at a time; `settled` flips true after STABLE_SAMPLES equal in a row.
 * @param {{stableNeeded?:number}} [opts]
 * @returns {{push:(fp:string)=>boolean, readonly settled:boolean, readonly last:string|null, readonly samples:number}}
 */
export function createSettleTracker({ stableNeeded = STABLE_SAMPLES } = {}) {
  let last = null;
  let run = 0;
  let samples = 0;
  return {
    push(fp) {
      samples++;
      run = (typeof fp === 'string' && fp === last) ? run + 1 : 1;
      last = fp;
      return run >= stableNeeded;
    },
    get settled() { return run >= stableNeeded; },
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
    return { ok: false, reason: `styles/DOM never settled within the settle budget (${settle?.samples ?? 0} samples) - capture marked unverified, no findings emitted from it` };
  }
  if (postFingerprint == null || postFingerprint !== settle.fingerprint) {
    return { ok: false, reason: 'the page changed while styles were being read (fingerprint differs before vs after the capture) - capture marked unverified, no findings emitted from it' };
  }
  return { ok: true };
}
