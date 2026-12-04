/**
 * @fileoverview The "did the right files run" check shared by the preflight, the branch tier and a shard: the timing report
 * is the only evidence of WHICH files ran, so a selection that is positively wrong, or cannot be verified, fails closed.
 * Extracted from `run-tests.mjs` (which is at its size ratchet); behaviour unchanged.
 *
 * @module scripts/lib/test-selection-check
 */
import { ranFiles, ranFilesUnavailableReason } from './test-timing-report.mjs';

/**
 * @param {{timingText: string|null, label: string, selection: {skipped: Array<{file: string}>, expected: Set<string>}}} input
 * @returns {{failed: boolean, lines: string[]}}
 */
export function checkSelection({ timingText, label, selection }) {
  const ran = ranFiles(timingText);
  if (ran === null) {
    return { failed: true, lines: [`${label}: selection UNVERIFIED (${ranFilesUnavailableReason(timingText)}), so it cannot be confirmed that the right files ran. Failing rather than reporting a pass; re-run, or use npm test.`] };
  }
  const skippedSet = new Set(selection.skipped.map((x) => x.file));
  const ranSkipped = [...ran].filter((x) => skippedSet.has(x)).sort();
  const missing = [...selection.expected].filter((x) => !ran.has(x)).sort();
  // Equality, both directions: a file that ran and was neither expected nor declared skipped is a selection that
  // does not mean what it says (audit M9).
  const unexpected = [...ran].filter((x) => !selection.expected.has(x) && !skippedSet.has(x)).sort();
  if (!ranSkipped.length && !missing.length && !unexpected.length) return { failed: false, lines: [] };
  const more = (a) => `${a.slice(0, 10).join(', ')}${a.length > 10 ? ` (+${a.length - 10} more)` : ''}`;
  const lines = [`${label}: the files that ran are not the files that were selected.`];
  if (ranSkipped.length) lines.push(`  ran although declared skipped: ${ranSkipped.join(', ')}`);
  if (unexpected.length) lines.push(`  ran but were not selected: ${more(unexpected)}`);
  if (missing.length) lines.push(`  expected but did not run: ${more(missing)}`);
  return { failed: true, lines };
}
