/**
 * @fileoverview Stale hydrated tooling (docs/plans/fleet-unclaimed-work-and-switch-friction.md §2.4 c).
 *
 * In a consumer, a linked worktree runs the fleet CLI from its own copy of the synced tree (`scripts/.claude-skills/`,
 * copied in by `npm run skills:hydrate`). That copy does not update when the main checkout is re-synced, so a session
 * can run older tooling than its siblings without knowing it (2026-10-11: a worktree lacked `fleet release` entirely).
 * The copy's bundle stamp is `scripts/.sync-manifest.json` (`commitSha`, `generatedAt`); this compares it with the
 * main checkout's. stderr only — `--json` output stays clean — and never an error: a warning cannot fail a verb.
 * The source repo runs its tracked `scripts/` and is never checked. Identity is the EXECUTING copy's: the checkout is
 * derived from `scriptDir`, never from the working directory, so running one worktree's copy from another directory
 * judges the copy that actually ran.
 *
 * @module scripts/lib/fleet/bundle-stamp
 */
import fs from 'node:fs';
import path from 'node:path';
import { samePath } from '../harness-paths.mjs';
import { gitCommonDir, repoToplevel } from './git-facts.mjs';
import { checkMarkerRemedies } from '../worktree-preflight.mjs';

export const HYDRATE_HINT = 'npm run skills:hydrate';
const SYNCED_DIR = '.claude-skills';
const MANIFEST = path.join('scripts', '.sync-manifest.json');

function readStamp(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const at = Date.parse(j.generatedAt);
    return { ok: true, commitSha: typeof j.commitSha === 'string' && j.commitSha.trim() ? j.commitSha.trim() : null, at: Number.isFinite(at) ? at : null };
  } catch (e) { return { ok: false, reason: e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
}

/**
 * The warning for a stale hydrated copy, or null when there is nothing to say (the source repo, the main checkout,
 * or a copy as new as the main checkout's).
 * @param {{scriptDir: string}} a scriptDir = the directory the running fleet.mjs lives in
 * @returns {string|null}
 */
export function staleBundleWarning({ scriptDir }, { top = repoToplevel, common = gitCommonDir, remedies = checkMarkerRemedies } = {}) {
  // Only a synced copy can be stale: `<root>/scripts/.claude-skills/fleet.mjs`.
  const dir = path.resolve(scriptDir);
  if (path.basename(dir) !== SYNCED_DIR || path.basename(path.dirname(dir)) !== 'scripts') return null;
  const root = path.dirname(path.dirname(dir));
  const t = top(root); const c = common(root);
  if (t.ok && !samePath(t.dir, root)) return null; // the copy is not at a checkout's root: not the layout this judges
  if (!t.ok || !c.ok || path.basename(c.dir).toLowerCase() !== '.git') return null;
  const mainRoot = path.dirname(c.dir);
  if (samePath(mainRoot, t.dir)) return null; // the main checkout: its copy IS the reference
  const mine = readStamp(path.join(t.dir, MANIFEST));
  const theirs = readStamp(path.join(mainRoot, MANIFEST));
  if (!theirs.ok) return null; // nothing to compare against: the main checkout has no stamp either
  if (!mine.ok) return missingStampWarning(t.dir, mine.reason, theirs.commitSha, remedies);
  // Two stamps that name no commit are not the same bundle: they are compared by time alone, below.
  if (mine.commitSha !== null && mine.commitSha === theirs.commitSha) return null;
  if (mine.at !== null && theirs.at !== null && mine.at >= theirs.at) return null; // newer or equal here
  return `fleet: this worktree's synced tooling (${String(mine.commitSha ?? '?').slice(0, 12)}) is older than the main checkout's (${String(theirs.commitSha ?? '?').slice(0, 12)}) — run ${HYDRATE_HINT}`;
}

/**
 * WHY this worktree has no stamp, and the remedy that actually fixes it. The paths agree (hydrate writes
 * `scripts/.sync-manifest.json`, this reads it); the measured cause (2026-11-28) was a consumer `skills:hydrate` that is a
 * pre-stamp copy of the canonical one-liner, so re-running it can NEVER stamp the tree — the old "run skills:hydrate" remedy
 * was a loop. Never "copy the stamp alone": a stamp over older tooling would certify that tooling as the main checkout's.
 * @param {string} worktree @param {string} reason @param {string|null} mainSha @param {typeof checkMarkerRemedies} remedies
 */
function missingStampWarning(worktree, reason, mainSha, remedies) {
  const head = `fleet: this worktree's synced tooling has no bundle stamp (${reason}) while the main checkout's is ${String(mainSha ?? '?').slice(0, 12)} — it may be older`;
  let res = null;
  try { res = remedies(worktree); } catch { /* an unreadable package.json: nothing is known about the hydrator */ }
  const stampless = res?.stampless ?? [];
  if (stampless.length > 0) {
    return `${head}. This repo's package.json "${stampless.join('", "')}" copies the tooling but NOT the stamp (it predates the stamp copy), `
      + `so re-running it will not fix this: replace it with the canonical entry (the doctor probe hydration/remedy-missing prints it), then run ${HYDRATE_HINT} here`;
  }
  const caps = Object.values(res?.stampCapability ?? {});
  if (caps.length > 0 && caps.every((c) => c === 'stamps')) {
    return `${head}: it was hydrated before its hydrator copied the stamp, or not since — run ${HYDRATE_HINT}`;
  }
  // A file-based hydrator, or none readable: its program is not visible here, so do not claim it copies the stamp.
  return `${head}. Could not verify that this repo's hydrate script copies scripts/.sync-manifest.json — check that it does `
    + `(the canonical entry is printed by the doctor probe hydration/remedy-missing), then run ${HYDRATE_HINT}`;
}

/**
 * A claim bound to a worktree that has NO synced tooling, in a consumer layout (this CLI runs as `scripts/.claude-skills/fleet.mjs`):
 * the tree is gitignored, so `git worktree add` never populates it and the session's first `node scripts/.claude-skills/...`
 * dies on MODULE_NOT_FOUND (consumer report 2026-11-15). The exact command, or null. A warning, not a refusal: the claim is
 * still the coordination record the fleet needs, and hydrating changes the worktree, which is the session's to do.
 * @param {{scriptDir: string, worktree: string|null}} a
 */
export function missingToolingWarning({ scriptDir, worktree }, { exists = fs.existsSync } = {}) {
  const dir = path.resolve(scriptDir);
  if (!worktree || path.basename(dir) !== SYNCED_DIR || path.basename(path.dirname(dir)) !== 'scripts') return null;
  if (exists(path.join(worktree, 'scripts', SYNCED_DIR, 'fleet.mjs'))) return null;
  return `${worktree} has no synced tooling (scripts/${SYNCED_DIR}/ is gitignored, so a new worktree lacks it): run \`${HYDRATE_HINT}\` in that worktree before any other fleet or audit command`;
}
