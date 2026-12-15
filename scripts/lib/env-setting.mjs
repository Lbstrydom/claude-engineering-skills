/**
 * @fileoverview Pure `.env` setting writer + value-origin resolver.
 *
 * Extracted from gemini-review.mjs's `applyProviderSetting` (Cluster B / Phase 3)
 * so a second `.env` mutator (azure-doctor) doesn't duplicate the line-editing
 * logic (#1 DRY). Pure — no IO — so the edit semantics are unit-testable and the
 * caller owns the read/atomic-write (#11).
 *
 * **Safety posture for a secret-bearing file (plan §8 R4):**
 *   - Only the target key's line is inserted/replaced/removed. Unrelated lines —
 *     including secret values — are preserved byte-for-byte.
 *   - The file's dominant line ending (CRLF vs LF) is preserved; we never rewrite
 *     every line ending of a Windows `.env`.
 *   - Blank-line runs are NOT collapsed by default. `applyProviderSetting`'s
 *     historical normalisation is opt-in via `{ reformat: true }`, so its output
 *     stays byte-identical while a fresh caller (azure-doctor) leaves the user's
 *     formatting untouched.
 *
 * **dotenv is the oracle.** What a value "reads back as" is decided by the
 * installed `dotenv` (via `parseEnvText` in shared-cloud-config.mjs, which is
 * already inside the single-oracle import chain), never by a second parser here.
 * A write picks the first encoding (bare, then `"`, `'`, backtick) that dotenv
 * reads back unchanged, and the finished file is parsed once more before it is
 * returned; a value no encoding can carry is refused WITHOUT echoing it (it may
 * be a secret).
 *
 * @module scripts/lib/env-setting
 */

import { parseEnvText, readsBackAs } from './shared-cloud-config.mjs';

/** Escape a string for use as a literal inside a RegExp. */
// @duplicate-justification: target=scripts/lib/cli-io.mjs:escapeRegExp reason=this module stays pure (no IO; its only import is the dotenv-parse seam in shared-cloud-config.mjs) so a second .env mutator can unit-test it in isolation; importing cli-io.mjs (which pulls in node:fs/node:crypto for its own unrelated helpers) would be a backwards coupling for a 2-line utility, so the copy stays local and justified here instead
function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Detect the dominant line ending so we can round-trip it. */
function detectEol(text) {
  return /\r\n/.test(text) ? '\r\n' : '\n';
}

/**
 * A `\r` or `\n` inside `key`/`value`/`comment` lets it break out of the single
 * line it is meant to occupy and inject one or more arbitrary `KEY=VALUE`
 * assignments into the target `.env` on the next write (audit finding
 * d48b8d8a, HIGH). Neither call site today has a legitimate multi-line value
 * — a newline here is either a caller bug or a crafted/corrupted input — so
 * this fails loud rather than silently stripping it, matching
 * `assertSafeFingerprint`'s posture in outbox-envelope.mjs.
 * @param {string} label - which argument, for the error message
 * @param {unknown} v
 */
function assertSingleLine(label, v) {
  if (typeof v === 'string' && /[\r\n]/.test(v)) {
    // The value is never echoed: it may be a secret. Key and comment are not secret.
    const got = label === 'value' ? '' : ` (got ${JSON.stringify(v)})`;
    throw new TypeError(`applyEnvSetting: ${label} must not contain a line break${got}`);
  }
}

/**
 * Encode `value` so dotenv reads exactly `value` back, or return null.
 * Bare form first (keeps every previously-safe write byte-identical), then the
 * three quote styles. Each candidate is checked against dotenv itself, so a value
 * with `#`, edge whitespace, quotes or backslashes gets whichever form survives and
 * one no form can carry (e.g. all three quote kinds plus a `#`) yields null.
 * @returns {string|null}
 */
function encodeForDotenv(value) {
  // Never bare when it opens with a quote: dotenv would pair that quote with one on a
  // LATER line (a neighbour), so it is unsafe beside other assignments even if it reads
  // back alone.
  const bare = /^["'`]/.test(value) ? [] : [value];
  for (const enc of [...bare, `"${value}"`, `'${value}'`, `\`${value}\``]) {
    if (readsBackAs(enc, value)) return enc;
  }
  return null;
}

/**
 * Is `lines[i]` (already matched by `keyRe`) a real assignment of `key`, per dotenv?
 * Rename ONLY the key on that line to a probe name that occurs nowhere in the file
 * and parse the whole file: if the probe shows up as a key it is a real assignment,
 * otherwise the line sits inside another value and is ignored. A unique probe also
 * sees through later duplicates of the same key. For a real assignment, parse the
 * renamed line ALONE too: a different value means it spans several lines, and
 * replacing one line would leave the rest behind as new assignments, so refuse.
 * Errors name only `key`, never a value.
 */
function isRealAssignment(lines, i, key, eol) {
  const all = lines.join(eol);
  let probe = '__ENV_SETTING_PROBE__';
  for (let n = 0; all.includes(probe); n++) probe = `__ENV_SETTING_PROBE_${n}__`;
  const renamed = lines[i].replace(new RegExp(`^(\\s*(?:export\\s+)?)${escapeRegExp(key)}(?=\\s*=|:\\s)`), `$1${probe}`);
  const probed = lines.slice();
  probed[i] = renamed;
  const whole = parseEnvText(probed.join(eol));
  if (!Object.hasOwn(whole, probe)) return false;
  const alone = parseEnvText(renamed);
  if (!Object.hasOwn(alone, probe) || alone[probe] !== whole[probe]) {
    throw new TypeError(`applyEnvSetting: the current value of ${key} spans several lines; edit it by hand. Nothing was written.`);
  }
  return true;
}

/**
 * Compute new `.env` contents after inserting / replacing / removing one key.
 *
 * @param {string} existingText - current file contents ('' when the file is absent)
 * @param {string} key - env var name (e.g. `AZURE_OPENAI_EMBED_DEPLOYMENT`)
 * @param {string|null} value - new value; `null` REMOVES the key (and its managed comment)
 * @param {{comment?: string|null, reformat?: boolean}} [opts]
 *   - `comment`: a managed comment line written directly above an INSERTED key,
 *     and removed with the key on `value === null` (only if it's the line above).
 *   - `reformat`: collapse blank-line runs to a single blank (opt-in — matches the
 *     legacy `applyProviderSetting` output). Default false: preserve user formatting.
 * @returns {{text: string, changed: boolean}} `text` equals the input when nothing changed.
 */
export function applyEnvSetting(existingText, key, value, opts = {}) {
  const { comment = null, reformat = false } = opts;
  assertSingleLine('key', key);
  assertSingleLine('value', value);
  assertSingleLine('comment', comment);
  const eol = detectEol(existingText || '');
  const eolEsc = escapeRegExp(eol);
  if (typeof key !== 'string' || !/^[\w.-]+$/.test(key)) {
    throw new TypeError(`applyEnvSetting: key ${JSON.stringify(key)} is not a name dotenv can read`);
  }
  // dotenv's own assignment forms: optional `export `, then `KEY=` or `KEY: `.
  const keyRe = new RegExp(`^\\s*(export\\s+)?${escapeRegExp(key)}(?:\\s*=|:\\s)`);
  const encoded = value === null ? null : encodeForDotenv(value);
  if (value !== null && encoded === null) {
    throw new TypeError(
      `applyEnvSetting: the value for ${key} cannot be written so that dotenv reads it back unchanged ` +
      '(it mixes characters that no bare, double-quoted, single-quoted or backtick form can carry). ' +
      'Nothing was written; the value is not shown. Encode it (e.g. base64) before storing.');
  }
  const lines = existingText && existingText.length ? existingText.split(/\r?\n/) : [];
  // ALL matching lines. dotenv resolves a duplicated key to the LAST assignment,
  // so we must act on the last (audit H3): editing the first while a later dupe
  // wins would report success yet leave the effective value unchanged.
  // Only REAL assignments count. A line the regex matches may sit inside another key's
  // multi-line quoted value; dotenv is the judge of which, never a second parser here.
  const matchIdx = [];
  lines.forEach((l, i) => { if (keyRe.test(l) && isRealAssignment(lines, i, key, eol)) matchIdx.push(i); });
  // Keep the `export ` prefix of the line we replace (the last one, the one dotenv uses).
  const exportPrefix = matchIdx.length && /^\s*export\s/.test(lines[matchIdx[matchIdx.length - 1]]) ? 'export ' : '';

  if (value === null) {
    // REMOVE. No key → genuine no-op (input returned verbatim). Remove ALL dupes
    // (+ each managed comment directly above) so nothing stale survives.
    if (matchIdx.length === 0) {
      // dotenv also breaks lines at a lone CR, which the split above does not: never report
      // "nothing to remove" while dotenv still reads the key.
      if (Object.hasOwn(parseEnvText(existingText || ''), key)) {
        throw new TypeError(`applyEnvSetting: dotenv reads ${key} from this file but its line was not found (unusual line endings); edit it by hand. Nothing was written.`);
      }
      return { text: existingText, changed: false };
    }
    for (let k = matchIdx.length - 1; k >= 0; k--) {
      const idx = matchIdx[k];
      lines.splice(idx, 1);
      if (comment && idx - 1 >= 0 && lines[idx - 1] === comment) lines.splice(idx - 1, 1);
    }
  } else if (matchIdx.length === 0) {
    // INSERT. Separate from prior content with one blank line if needed.
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    if (comment) lines.push(comment);
    lines.push(`${key}=${encoded}`);
  } else {
    // REPLACE the LAST (dotenv-effective) assignment; drop earlier dupes of the
    // SAME key so the file matches what dotenv actually resolves.
    lines[matchIdx[matchIdx.length - 1]] = `${exportPrefix}${key}=${encoded}`;
    for (let k = matchIdx.length - 2; k >= 0; k--) lines.splice(matchIdx[k], 1);
  }

  let text = lines.join(eol);
  if (reformat) {
    // Opt-in normalisation (legacy applyProviderSetting output): collapse blank
    // runs AND strip trailing blank lines to exactly one terminal EOL.
    text = text.replace(new RegExp(`(?:${eolEsc}){3,}`, 'g'), eol + eol)
               .replace(new RegExp(`(?:${eolEsc})*$`), '') + eol;
  } else {
    // Default: preserve the user's formatting, including terminal blank lines
    // (audit L1/M1). Only GUARANTEE the file ends with a newline — never strip.
    if (!text.endsWith(eol)) text += eol;
  }
  // Final guard: dotenv must read the finished file as intended. Catches what a
  // line-based edit cannot see (e.g. a half-open quote earlier in the file that
  // swallows our line) instead of writing a file that silently reads wrong.
  // It also requires every OTHER key to read exactly as before and no new key to
  // appear: an assignment-looking line inside another key's multi-line quoted
  // value is matched by the line edit but is not an assignment, so editing it would
  // silently change that other key. Refuse (naming the key, never a value).
  const after = parseEnvText(text);
  const before = parseEnvText(existingText || '');
  const changedOthers = new Set();
  for (const k of Object.keys(before)) if (k !== key && after[k] !== before[k]) changedOthers.add(k);
  for (const k of Object.keys(after)) if (k !== key && !Object.hasOwn(before, k)) changedOthers.add(k);
  if (changedOthers.size) {
    // Count only: a name dotenv discovers may be a fragment of a secret.
    throw new TypeError(
      `applyEnvSetting: editing ${key} would change ${changedOthers.size} other key(s). ` +
      'Nothing was written; names and values of the others are not shown.');
  }
  const ok = value === null ? !Object.hasOwn(after, key) : after[key] === value;
  if (!ok) {
    throw new TypeError(
      `applyEnvSetting: dotenv would not read ${key} as intended from the edited file ` +
      '(an earlier line may be malformed or still define the key). Nothing was written; the value is not shown.');
  }
  return { text, changed: true };
}

/**
 * Resolve a key's value AND whether an active process-environment value would
 * shadow the file we can write (plan §2 / H6→H10).
 *
 * `fileValue` is what dotenv itself reads for the key (quotes stripped, inline
 * comments dropped, last assignment wins, `export KEY=` honoured), so it compares
 * equal to the live `process.env` value dotenv would have produced from the same file.
 *
 * We do NOT claim to recover the value's *origin* — once dotenv has merged, a
 * `process.env` value is indistinguishable from one loaded out of a `.env`, and
 * dotenv here is `override:false` so a shell export beats the file anyway. What
 * IS observable: parse the target file directly and compare its value to the live
 * `process.env` value. The doctor uses `liveValue !== fileValue` (after writing)
 * to warn that a shell export will keep overriding the file — a claim we can
 * actually support.
 *
 * @param {string} key
 * @param {{envFileText?: string}} [opts] - the ALREADY-READ target file text ('' if absent).
 *   The caller reads the file (this module stays pure/IO-free).
 * @returns {{fileValue: string|null, liveValue: string|null}}
 */
export function resolveEnvValue(key, opts = {}) {
  const { envFileText = '' } = opts;
  const parsed = parseEnvText(envFileText);
  const fileValue = Object.hasOwn(parsed, key) ? parsed[key] : null;
  const live = process.env[key];
  return { fileValue, liveValue: (live === undefined ? null : live) };
}

export const _internals = { escapeRegExp, detectEol };
