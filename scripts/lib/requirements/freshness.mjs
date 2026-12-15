/**
 * @fileoverview Per-file freshness of the requirements ledger: which version of a file a rule was read from.
 * Plan: docs/plans/rules-in-audits.md §2.2.
 *
 * One sha256 per file, stored in `ledger.json` as `fileHashes`. It is the hash of the file's bytes with CR+LF folded
 * to LF (`canonicalizeEol`), so a Windows and a Linux checkout of one commit agree.
 *
 * @module scripts/lib/requirements/freshness
 */
import crypto from 'node:crypto';
import { canonicalizeEol } from '../file-io.mjs';

/**
 * The ledger's hash of a file's content.
 * @param {Buffer|string} content the file's bytes (a string is taken as UTF-8)
 * @returns {string} 64 lower-case hex characters
 */
export function contentHash(content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf-8');
  return crypto.createHash('sha256').update(canonicalizeEol(bytes)).digest('hex');
}
