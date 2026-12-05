/**
 * @fileoverview The two seeds a module graph cannot see, both DECLARED by the consumer (wine's design, WCA
 * prepush-affected-unit-tests, 2026-12-05):
 *   - `alwaysRun` globs: tests that run on every push whatever changed (contract tests that scan files instead of
 *     importing them; wine has 377 under tests/unit/contracts/**).
 *   - `mentionScan`: a test whose TEXT names a changed path is selected. Covers specs that read a file through `fs`
 *     (a hook, SQL, a baseline) and modules that were deleted or renamed. A needle is the repo-relative path, plus the
 *     basename when it is at least 6 characters and no more than 3 tracked files share it (a short or common basename
 *     would select half the suite).
 * Pure: the caller supplies the tracked-file list and a reader. Plan: docs/plans/prepush-affected-tests.md.
 *
 * @module scripts/lib/prepush-affected/seeds
 */
import { globMatch } from '../glob-match.mjs';

/** A tracked file vitest would treat as a test, by name. The executed-set check catches any the config excludes. */
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Does `p` sit under one of vitest's filters? A filter is a path prefix here (vitest's own match is a substring). */
export const underFilters = (p, filters) => filters.length === 0 || filters.some((f) => p === f || p.startsWith(f.endsWith('/') ? f : `${f}/`));

/** The tracked test files under the filters. */
export const candidateTests = (tracked, filters) => tracked.filter((p) => TEST_FILE.test(p) && underFilters(p, filters));

/** Tracked files matching any `alwaysRun` glob. */
export const alwaysRunFiles = (tracked, globs) => (globs.length ? tracked.filter((p) => globs.some((g) => globMatch(g, p))).sort() : []);

const base = (p) => p.slice(p.lastIndexOf('/') + 1);

/**
 * The strings whose presence in a test's text selects it.
 * @param {string[]} changedPaths every changed path, deleted ones included
 * @param {string[]} tracked every tracked file (for basename counts)
 */
export function mentionNeedles(changedPaths, tracked) {
  const counts = new Map();
  for (const p of tracked) counts.set(base(p), (counts.get(base(p)) ?? 0) + 1);
  const needles = new Set();
  for (const p of changedPaths) {
    needles.add(p);
    const b = base(p);
    if (b.length >= 6 && (counts.get(b) ?? 0) <= 3) needles.add(b);
  }
  return [...needles];
}

/**
 * Tests whose text names a needle.
 * @param {string[]} tests candidate test files
 * @param {string[]} needles
 * @param {(p: string) => string|null} readText null when unreadable
 * @returns {{ok: true, files: string[]} | {ok: false, reason: string}} an unreadable candidate is a failure, never a skip
 */
export function mentionedTests(tests, needles, readText) {
  if (needles.length === 0) return { ok: true, files: [] };
  const out = [];
  for (const t of tests) {
    const text = readText(t);
    if (text === null) return { ok: false, reason: `could not read ${t} for the mention scan` };
    if (needles.some((n) => text.includes(n))) out.push(t);
  }
  return { ok: true, files: out.sort() };
}
