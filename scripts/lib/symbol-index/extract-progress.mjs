/**
 * @fileoverview The extractor's stderr progress line.
 *
 * Split out of `symbol-index/extract.mjs`.
 *
 * @module scripts/lib/symbol-index/extract-progress
 */

export function emitProgress(msg) {
  process.stderr.write(`  [extract] ${msg}\n`);
}
