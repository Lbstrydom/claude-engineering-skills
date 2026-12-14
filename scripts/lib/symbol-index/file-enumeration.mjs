/**
 * @fileoverview Which files an extraction run walks, which the repo owns, and the coverage universe.
 *
 * Split out of `symbol-index/extract.mjs`.
 *
 * @module scripts/lib/symbol-index/file-enumeration
 */

import path from 'node:path';
import fs from 'node:fs';
import { ignoredUntrackedPaths } from '../disowned-paths.mjs';

// Directory names skipped during enumeration. Found live: wine-cellar-app
// hung in ts-morph for 30+ min when walking `dist/` (bundled minified JS).
// Build outputs, caches, and generated artifacts are noise for symbol
// extraction and would also fire the dep-cruiser exclude regex anyway.
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.audit-loop',
  'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.parcel-cache', '.turbo', '.svelte-kit',
  '.vite', '.vercel', '.netlify', '.serverless',
  'public/build', // common Remix/RR pattern; real bundled output
  // .claude is Claude Code's per-repo state. Worktrees inside (.claude/worktrees/*)
  // duplicate the full source tree N times — found live: wine-cellar had 5
  // worktrees inflating its file count from ~1500 to 7635, OOM'ing ts-morph.
  '.claude',
  // Python virtualenvs and bytecode caches. Pure WALK-COST pruning, not the
  // ownership mechanism — `enumerateFilesWithOwnership` below is what actually
  // decides whether a tree belongs to the repo. Listed because descending a
  // site-packages tree costs a readdir per directory for an answer git already
  // knows: one consumer's `.venv` contributed 648 of 3,963 disowned files.
  '.venv', 'venv', '__pycache__',
]);

// Exported for MEASUREMENT ONLY (2026-07-18) — `scripts/spikes/observed-graph-
// discovery-spike.mjs` must measure the REAL symbol-layer enumerator, because
// the whole question it answers is whether this walker's inventory can be fed
// to dep-cruiser. Measuring a re-implementation would reproduce the exact
// layers-disagree bug the spike exists to investigate. Exporting a pure,
// side-effect-free walker is not an implementation of
// docs/plans/observed-graph-discovery-unification.md design (e) — that plan
// remains blocked on the measurements this export enables.
/**
 * Pure gate for the coverage-measurement "was this a full run" decision
 * (b021576b). `null` means no restriction was ever passed (--files/
 * --files-from absent) — the only genuine full-run case. `[]` means a
 * restriction WAS passed and resolved to zero files (e.g. an incremental
 * diff touching only docs/config) — a real, valid, ZERO-file incremental
 * run, not a full one; measuring it as full would compute the coverage
 * ratio against the wrong denominator (plan §2.1.3 row 4).
 *
 * @param {string[]|null} files - `args.files` as parsed by parseArgs
 * @returns {boolean}
 */
export function isFullRunFromFiles(files) {
  return files === null;
}

/**
 * Choose the file list the coverage DENOMINATOR is computed from.
 *
 * PURE (the walk is injected) because this one decision is the whole fix, and
 * it is invisible from the outside: both branches return a plausible array, so
 * a wrong choice yields a real-looking ratio rather than an error.
 *
 * `restrictFiles` scopes SYMBOL EXTRACTION. Coverage asks a different question
 * — "of the repo's eligible files, how many did the cruiser reach" — and the
 * cruiser walks the whole tree on every run. Measuring a whole-repo numerator
 * against a changed-files denominator would be nonsense, which is why coverage
 * used to be suppressed on incremental runs entirely. Suppression was the safe
 * call; it also meant the gate read `unknown` for 13 days at a time. Walking
 * the universe independently is the honest one.
 *
 * Generic in what a "walk result" is: it passes `extractionWalk` straight
 * through, so the caller may hand it a bare file array (the original contract)
 * or the richer `enumerateFilesWithOwnership` record. The decision this
 * function owns — *walk again, or reuse?* — does not depend on the shape.
 *
 * @param {string} repoRoot
 * @param {string[]|null} restrictFiles - null = full run
 * @param {T} extractionWalk - the already-enumerated extraction scope
 * @param {(root: string, restrict: string[]|null) => T} enumerate
 * @returns {T} the coverage universe
 * @template T
 */
export function coverageUniverse(repoRoot, restrictFiles, extractionWalk, enumerate) {
  // A full run already enumerated the whole repo — walking twice would be
  // identical work for an identical answer.
  if (isFullRunFromFiles(restrictFiles)) return extractionWalk;
  return enumerate(repoRoot, null);
}

/**
 * Enumerate the extraction scope AND say which of the walked paths this repo
 * does not own.
 *
 * **Why git, and not a longer `SKIP_DIRS`.** `SKIP_DIRS` is a fixed list of
 * directory NAMES, so it can only exclude the vendored trees we happened to
 * think of. Every repo already publishes the authoritative answer in its
 * `.gitignore`, and asking git makes a consumer that vendors something new
 * correct with no change here. Measured in a consumer repo 2026-09-04:
 * **3,963 of 5,158 walked files (76.8%) were ignored-and-untracked**, the
 * largest single contributor being `scripts/.claude-skills/` — this very
 * bundle, 553 files, indexed as if it were the consumer's own code and then
 * counted against them by the duplication score. The whole `check-ignore`
 * round trip cost 145ms against a 175ms walk.
 *
 * **The predicate is ignored AND UNTRACKED**, delegated to the single oracle in
 * `lib/disowned-paths.mjs` rather than re-implemented — a repo that
 * deliberately tracks a path matching one of its own ignore patterns still owns
 * that path, and `git check-ignore` alone would drop it.
 *
 * **Degradation is fail-open and LOUD.** Outside a work tree (a consumer's
 * duplication detector materialises files under a temp root) nothing is
 * classified, so nothing is excluded — the pre-2026-09-04 behaviour — and
 * `degraded` says the corpus was not verified rather than confirmed clean.
 *
 * A restricted run (`--files`/`--files-from`) is passed through unfiltered: its
 * list comes from a git diff or an explicit caller, so it is already scoped,
 * and classifying it would spend a git round trip per incremental refresh to
 * re-confirm what the caller already decided.
 *
 * @param {string} repoRoot
 * @param {string[]|null} restrictFiles - null = full walk
 * @param {(root: string, candidates: string[]) => {paths: Set<string>, degraded: boolean, warning: string|null}} [classify]
 * @returns {{files: string[], disowned: Set<string>|null, degraded: boolean,
 *            walked: number, warning: string|null}}
 *   `files` are absolute; `disowned` holds repo-relative forward-slash paths,
 *   and is `null` when nothing was classified (restricted run, or degraded).
 */
export function enumerateFilesWithOwnership(repoRoot, restrictFiles, classify = ignoredUntrackedPaths) {
  const walked = enumerateFiles(repoRoot, restrictFiles);
  if (restrictFiles != null) {
    return { files: walked, disowned: null, degraded: false, walked: walked.length, warning: null };
  }
  const rel = walked.map((f) => path.relative(repoRoot, f).split(path.sep).join('/'));
  const { paths, degraded, warning } = classify(repoRoot, rel);
  if (degraded) {
    return { files: walked, disowned: null, degraded: true, walked: walked.length, warning };
  }
  const files = walked.filter((_, i) => !paths.has(rel[i]));
  return { files, disowned: paths, degraded: false, walked: walked.length, warning: null };
}

export function enumerateFiles(repoRoot, restrictFiles) {
  // b021576b (origin/main) / Theme 3 (this branch) — the same fix landed
  // independently on both sides: `null`/`undefined` means "no restriction,
  // full walk"; `[]` means "a valid incremental scope of ZERO files" (e.g.
  // a diff touching only docs/config) — these are opposite intents. The old
  // `restrictFiles && restrictFiles.length > 0` check conflated them,
  // silently falling back to a full repo walk whenever the resolved scope
  // was legitimately empty. `!= null` (not `!==`) also covers `undefined`
  // defensively, though `args.files` is always explicitly `null` in practice.
  if (restrictFiles != null) {
    return restrictFiles.map(f => path.isAbsolute(f) ? f : path.join(repoRoot, f));
  }
  // Default: walk repo for source files. Keep the walk small + fast.
  const out = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      // Removed mid-walk is not a loss. Anything else is: a silently skipped
      // subtree would publish a smaller repo as a complete one.
      if (err.code === 'ENOENT' && dir !== repoRoot) return;
      throw new Error(`enumerate: cannot list ${dir} (${err.code || err.message})`, { cause: err });
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(full);
    }
  }
  walk(repoRoot);
  return out;
}
