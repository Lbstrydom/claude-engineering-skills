/**
 * @fileoverview Options for the import-graph cruise (extract.mjs).
 *
 * **The cruise must not parse what the repo does not own** (upstream a8b53b6b,
 * ai-organiser). dependency-cruiser walks whole source directories, and
 * ownership was applied only to the edges it returned, so every gitignored file
 * under a target was still read and held: 945 MB of session bundles under
 * `scripts/` ran extract out of heap at 4 GB and at 8 GB, on a run that had
 * 124 touched files. The ownership set extract already computes becomes part of
 * `doNotFollow`: dependency-cruiser applies it when gathering files and again
 * before following an import, so a disowned file is never read. Not `exclude`,
 * which also erases the owned -> disowned edge that extract counts.
 *
 * @module scripts/lib/symbol-index/cruise-options
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_EXCLUDE = '(^|/)(node_modules|\\.git|\\.audit-loop|dist|build|coverage|out|\\.next|\\.nuxt|\\.cache)(/|$)';

const posix = (p) => p.split(path.sep).join('/');
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One anchored alternation covering every disowned path, collapsed to the
 * highest directory that holds no owned file. Relative to `cwd`, which is the
 * base dependency-cruiser reports module sources in.
 *
 * @param {{disowned: Set<string>|null, ownedFiles: string[], repoRoot: string, cwd?: string}} args
 *   `disowned` is repo-relative forward-slash; `ownedFiles` is absolute and is
 *   the WHOLE owned walk, every extension — a directory is only collapsed when
 *   nothing owned is under it.
 * @returns {string|null} null when there is nothing to exclude
 */
export function disownedPattern({ disowned, ownedFiles, repoRoot, cwd = process.cwd() }) {
  if (!disowned || disowned.size === 0) return null;
  const ownedDirs = new Set();
  for (const file of ownedFiles) {
    // Deepest first, stopping at a known directory: its ancestors are already in.
    let dir = path.posix.dirname(posix(path.relative(repoRoot, file)));
    while (dir !== '.' && !ownedDirs.has(dir)) {
      ownedDirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  const roots = new Set();
  for (const rel of disowned) {
    const parts = rel.split('/');
    let i = 1;
    while (i < parts.length && ownedDirs.has(parts.slice(0, i).join('/'))) i++;
    roots.add(parts.slice(0, i).join('/'));
  }
  const alternatives = [...roots].map((r) => {
    const rel = posix(path.relative(cwd, path.join(repoRoot, r)));
    // cwd at or under the disowned root: its files report as bare names no prefix can cover.
    if (/^(?:(?:\.\.)(?:\/|$))*$/.test(rel)) throw new Error(`cwd is inside the disowned tree ${r} — run from the repository root`);
    return escapeRegex(rel);
  });
  return `^(?:${alternatives.join('|')})(?:/|$)`;
}

/** `.git` here or in any parent — asked of the disk, because this runs when git itself could not answer. */
function insideCheckout(dir) {
  let current = path.resolve(dir);
  // lstat: a dangling `.git` link is still a checkout, and `existsSync` follows it.
  while (!fs.lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return true;
}

/**
 * The `.dependency-cruiser.cjs` rule set, or `undefined`. A broken local config
 * costs layering violations, never the whole index.
 */
async function loadRuleSet(repoRoot, log) {
  const localConfig = path.join(repoRoot, '.dependency-cruiser.cjs');
  if (!fs.existsSync(localConfig)) return undefined;
  try {
    // pathToFileURL, not a bare path: a Windows drive path is not an ESM URL.
    return (await import(pathToFileURL(localConfig).href)).default;
  } catch (err) {
    log(`WARNING: could not load .dependency-cruiser.cjs (${err.message}); `
      + 'continuing with default rules — layering violations will not be reported');
    return undefined;
  }
}

/**
 * @param {{repoRoot: string, disowned?: Set<string>|null, ownedFiles?: string[],
 *          ownershipDegraded?: boolean, log?: (msg: string) => void, cwd?: string}} args
 * @returns {Promise<object>} dependency-cruiser `cruise` options
 * @throws when a CHECKOUT's ownership could not be asked: cruising it unfiltered
 *   is the out-of-memory path. A tree that is not a checkout has no ownership
 *   to ask and is cruised whole, as before.
 */
export async function buildCruiseOptions({
  repoRoot, disowned = null, ownedFiles = [], ownershipDegraded = false, log = () => {}, cwd,
}) {
  if (ownershipDegraded && insideCheckout(repoRoot)) {
    throw new Error('ownership of this checkout could not be determined, so the import graph is not '
      + 'built — an unfiltered cruise would parse every ignored file');
  }
  const pattern = disownedPattern({ disowned, ownedFiles, repoRoot, cwd });
  const options = {
    doNotFollow: { path: pattern ? ['node_modules', pattern] : 'node_modules' },
    exclude: { path: BASE_EXCLUDE },
  };
  const ruleSet = await loadRuleSet(repoRoot, log);
  if (ruleSet) options.ruleSet = ruleSet;
  return options;
}
