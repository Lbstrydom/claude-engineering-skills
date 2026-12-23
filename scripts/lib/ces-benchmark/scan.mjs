/**
 * @fileoverview Search everything about to be committed for the three real keys (docs/plans/ces-benchmark.md §2.5).
 * Results are counts only: a key value is never returned, logged or put in an error message.
 *
 * @module scripts/lib/ces-benchmark/scan
 */
import fs from 'node:fs';
import { redactSecrets } from '../secret-patterns.mjs';

export const REDACTION_FAILED = '[REDACTED:redaction-failed]';
const MIN_KEY_LENGTH = 16;

/** The forms a key can take in a file: plain, base64 at each of the three alignments, URL-encoded. */
function needles(key) {
  const bytes = Buffer.from(key, 'utf8');
  const out = [key];
  for (const raw of [bytes, Buffer.from(key, 'utf16le')]) {   // the second is how PowerShell encodes a command
    for (let offset = 0; offset < 3; offset++) {
      const b64 = Buffer.concat([Buffer.alloc(offset), raw]).toString('base64').replace(/=+$/, '');
      // only the characters that depend on the key's bytes alone, whatever stands before and after it
      const stable = b64.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + raw.length) * 8) / 6));
      out.push(stable, stable.replaceAll('+', '-').replaceAll('/', '_'));
    }
  }
  const percent = [...bytes].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('');
  out.push(encodeURIComponent(key), percent, percent.toUpperCase());
  return [...new Set(out)].flatMap((s) => [Buffer.from(s, 'utf8'), Buffer.from(s, 'utf16le')]);
}

function checkKeys(keys) {
  if (!Array.isArray(keys) || !keys.length) throw new Error('scan: no keys to search for');
  if (keys.some((k) => typeof k !== 'string' || k.length < MIN_KEY_LENGTH)) {
    throw new Error(`scan: every key must be at least ${MIN_KEY_LENGTH} characters`);
  }
}

/** A path is read from disk; {name, bytes} is taken as given. */
function load(file) {
  if (typeof file === 'string') return { name: file, bytes: fs.readFileSync(file) };
  if (typeof file?.name !== 'string' || file.bytes == null) throw new Error('scan: a file needs a name and bytes');
  return { name: file.name, bytes: Buffer.from(file.bytes) };
}

/**
 * @returns {{filesScanned: number, filesWithHits: number, hits: number}} hits counts (file, key) pairs
 */
export function findKeys(files, keys) {
  checkKeys(keys);
  const sets = keys.map(needles);
  let hits = 0;
  let filesWithHits = 0;
  for (const file of files) {
    const { name, bytes } = load(file);
    const places = [Buffer.from(name, 'utf8'), bytes];
    // base64 is often wrapped onto several lines
    if (bytes.includes(10)) places.push(Buffer.from(bytes.toString('latin1').replace(/\r?\n/g, ''), 'latin1'));
    // a key may be percent-encoded in part, so the decoded text is searched too
    for (const p of places.slice(0, 2)) {
      if (p.includes(37)) places.push(Buffer.from(p.toString('latin1').replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
    }
    const n = sets.filter((set) => set.some((needle) => places.some((p) => p.includes(needle)))).length;
    hits += n;
    if (n) filesWithHits++;
  }
  return { filesScanned: files.length, filesWithHits, hits };
}

/**
 * Blocks on any hit and on any error. Both the original bytes and the redacted ones are searched, so redaction
 * cannot hide a key that was there. `redact` is (text) => text.
 * @returns {{ok: boolean, reason: string|null, filesScanned: number, filesWithHits: number, hits: number,
 *   files: {name: string, bytes: Buffer}[]|null}} `files` is what may be committed, only when ok
 */
export function commitGate({ files, keys, redact = null }) {
  const blocked = (reason, counts = { filesScanned: 0, filesWithHits: 0, hits: 0 }) =>
    ({ ok: false, reason, ...counts, files: null });
  try {
    if (!files?.length) return blocked('nothing-to-scan');
    const original = files.map(load);
    const out = redact
      ? original.map((f) => ({ name: f.name, bytes: Buffer.from(redact(f.bytes.toString('utf8'))) }))
      : original;
    const counts = findKeys(redact ? [...original, ...out] : original, keys);
    return counts.hits ? blocked('key-found', counts) : { ok: true, reason: null, ...counts, files: out };
  } catch {
    return blocked('scanner-error');
  }
}

/** A copy of the row with every string redacted, names included; a string that cannot be redacted is replaced whole. */
// @duplicate-justification: target=scripts/lib/model-eval/expect-clean-report.mjs:redactDeep reason=this one also redacts property names and fails closed on a redaction error, which that private helper does not
export function redactRow(row, redact = redactSecrets) {
  const clean = (value) => {
    if (typeof value === 'string') {
      try {
        const { text } = redact(value);
        return typeof text === 'string' ? text : REDACTION_FAILED;
      } catch { return REDACTION_FAILED; }
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), clean(v)]));
    }
    return value;
  };
  return clean(row);
}
