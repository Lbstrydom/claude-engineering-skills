/**
 * @fileoverview The one read of an explicitly passed `--diff`. Both code-audit paths fail the same way on an unreadable
 * one: a targeted audit that silently runs with no diff audits the wrong thing.
 *
 * @module scripts/lib/audit/diff-input
 */
import fs from 'node:fs';
import { decodeDiffBytes } from '../file-io.mjs';

/**
 * @param {string} diffFile a unified-diff file path, as passed to `--diff`
 * @returns {string} its contents (possibly empty)
 * @throws {Error} naming the path, and the git-range misuse when it looks like one
 */
export function readDiffFile(diffFile) {
  try {
    return decodeDiffBytes(fs.readFileSync(diffFile)); // PowerShell's `>` writes UTF-16
  } catch (err) {
    const looksLikeRange = /\.\.|^[0-9a-f]{7,40}$/i.test(String(diffFile));
    throw new Error(
      `--diff "${diffFile}" is not a readable file (${err.code || err.message}). ` +
      (looksLikeRange
        ? `It looks like a git RANGE — --diff expects a unified-diff FILE: \`git diff base..HEAD > d.patch\` then \`--diff d.patch --changed <files>\`.`
        : `Pass a readable unified-diff file, or omit --diff.`)
    );
  }
}
