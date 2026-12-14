/**
 * @fileoverview argv → extraction scope for `symbol-index/extract.mjs`.
 *
 * Split out of `symbol-index/extract.mjs`.
 *
 * @module scripts/lib/symbol-index/extract-args
 */

import fs from 'node:fs';
import { assertKnownFlags, assertNoOperandsAfterTerminator } from '../cli-io.mjs';
import { parseFilesManifest } from './files-manifest.mjs';

/**
 * Every flag the extractor accepts. `assertKnownFlags` rejects anything else.
 *
 * **An entry here is a claim that a handler below does something with it** —
 * the lesson refresh-args.mjs records verbatim. `--since-commit` used to be
 * parsed into `args.sinceCommit` and then read by nothing at all; it is
 * removed rather than listed, because a flag that is accepted and ignored is
 * the exact bug this allowlist exists to prevent. No caller passed it (the
 * only two production callers, refresh-subprocess.mjs and
 * duplication-detector.mjs, spawn the extractor with `--root`/`--mode`/
 * `--files-from`/`--include-delegates`).
 */
export const KNOWN_FLAGS = Object.freeze([
  '--root', '--files', '--files-from', '--mode', '--include-delegates', '--materialised',
]);

/** `--mode` is validated against this, not accepted free-form. */
const KNOWN_MODES = Object.freeze(['full', 'incremental']);

/**
 * Resolve a flag's value from either the inline (`--flag=value`) or the
 * space-separated (`--flag value`) form.
 *
 * The space-separated form still rejects a value that looks like another flag
 * (round-1 L1, symbol-index-pipeline-reliability-hardening): without it,
 * `extract.mjs --files --mode incremental` silently consumed `--mode` as the
 * files value and left mode at its default. That guard cannot distinguish a
 * missing value from a legitimate path that begins with `--`, so the inline
 * form is the escape hatch for one (`--files-from=--weird-name.txt`), exactly
 * as refresh-args.mjs resolves the same tension.
 *
 * @returns {{value: string, consumedNext: boolean}}
 */
function takeFlagValue(argv, i, flagName, inlineValue) {
  if (inlineValue !== null) {
    if (inlineValue === '') {
      throw new Error(`${flagName} requires a non-empty value (got ${flagName}=)`);
    }
    return { value: inlineValue, consumedNext: false };
  }
  const value = argv[i + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(
      `${flagName} requires a non-empty value (got ${JSON.stringify(value ?? null)}). `
      + `If the value legitimately begins with "--", use the inline form: ${flagName}=<value>.`,
    );
  }
  return { value, consumedNext: true };
}

/**
 * Comma-separated, and comma is legal in a POSIX filename — so `--files` CANNOT
 * represent every valid path (M4). It is kept as the convenience form for hand
 * invocation; `--files-from` is the lossless one and the only route any
 * production caller uses. An empty record is an error rather than being dropped
 * by `.filter(Boolean)`, so a malformed list is diagnosed, not shortened.
 */
function splitFileList(value) {
  const parts = value.split(',');
  if (parts.some((p) => p === '')) {
    throw new Error(
      `--files contains an empty entry (got ${JSON.stringify(value)}). `
      + 'A path containing a comma cannot be expressed here — use --files-from manifest.txt, '
      + 'which is NUL-framed and lossless.',
    );
  }
  return parts;
}

function checkMode(value) {
  if (!KNOWN_MODES.includes(value)) {
    throw new Error(`--mode must be one of ${KNOWN_MODES.join('|')} (got ${JSON.stringify(value)})`);
  }
  return value;
}

/**
 * Flags that take a value: where it lands, and how it is checked.
 *
 * `--files-from` records the PATH only — the read happens after the loop. Doing
 * I/O during the loop made a missing manifest surface as a raw ENOENT stack
 * before the both-supplied check had run.
 */
const VALUE_FLAGS = Object.freeze({
  '--root': { key: 'root', parse: (v) => v },
  '--files': { key: 'filesInline', parse: splitFileList },
  '--files-from': { key: 'filesFromPath', parse: (v) => v },
  '--mode': { key: 'mode', parse: checkMode },
});

/**
 * Bare switches. `--materialised` marks a scratch directory of file CONTENTS,
 * not a work tree (duplication detector's base side): "which files does it own"
 * is not asked.
 */
const SWITCH_FLAGS = Object.freeze({
  '--include-delegates': 'includeDelegates',
  '--materialised': 'materialised',
});

/**
 * Consume the token at `i` into `raw`; returns how many EXTRA tokens it took.
 *
 * A bare positional is refused: assertKnownFlags stops validating at non-`--`
 * tokens by design, so `extract.mjs src/changed.js` used to be silently dropped
 * — an unrestricted full-repo walk promoted from what looked like a scoped run
 * (final-review-credit-queue fp 74ffa01a).
 *
 * Repeating a flag is refused too (shadow `a9ff15b5`): no precedence rule means
 * no precedence rule to get wrong.
 */
function applyToken(argv, i, raw, seen) {
  const eq = argv[i].indexOf('=');
  const flag = eq === -1 ? argv[i] : argv[i].slice(0, eq);
  const inlineValue = eq === -1 ? null : argv[i].slice(eq + 1);
  const spec = Object.hasOwn(VALUE_FLAGS, flag) ? VALUE_FLAGS[flag] : null;
  const switchKey = Object.hasOwn(SWITCH_FLAGS, flag) ? SWITCH_FLAGS[flag] : null;
  if (!spec && !switchKey) {
    throw new Error(
      `extract: no positional operands are accepted, but got ${JSON.stringify(argv[i])} `
      + `(argument ${i - 1}). Pass files via --files or --files-from.`,
    );
  }
  if (seen.has(flag)) {
    throw new Error(`${flag} was supplied more than once — the effective value would depend on argument order. Pass it exactly once.`);
  }
  seen.add(flag);
  if (switchKey) {
    if (inlineValue !== null) throw new Error(`${flag} does not take a value; got ${flag}=${inlineValue}`);
    raw[switchKey] = true;
    return 0;
  }
  const { value, consumedNext } = takeFlagValue(argv, i, flag, inlineValue);
  raw[spec.key] = spec.parse(value);
  return consumedNext ? 1 : 0;
}

/**
 * **Scope is resolved ONCE, after the loop, never by assignment order** (H1/M1,
 * audit-code-manifest round 1): supplying both routes is a hard error.
 * Argument-shape validation runs before any filesystem access, so a usage error
 * is always reported as a usage error.
 */
function resolveFiles({ filesInline, filesFromPath }) {
  if (filesFromPath !== null && filesInline !== null) {
    throw new Error(
      '--files and --files-from are mutually exclusive — supplying both made the effective '
      + 'scope depend on argument order. Pass only one (--files-from is the lossless route).',
    );
  }
  if (filesFromPath === null) return filesInline;
  // Wrap the read so a missing/unreadable manifest is a CLI diagnostic naming
  // the flag and path, not a bare Node stack from inside a child process.
  let text;
  try {
    text = fs.readFileSync(filesFromPath, 'utf-8');
  } catch (err) {
    throw new Error(`--files-from: cannot read manifest ${filesFromPath} (${err.code || err.message})`, { cause: err });
  }
  return parseFilesManifest(text, filesFromPath);
}

/**
 * Parse argv into the extraction scope.
 *
 * The `files` contract downstream is three-valued and must stay that way:
 * `null` = no restriction (full walk), `[]` = a real zero-file scope,
 * non-empty = that exact list. See `isFullRunFromFiles`/`b021576b`.
 */
export function parseArgs(argv) {
  // Reject unknown flags BEFORE any work: a misspelled scope flag
  // (`--files-form <manifest>`) used to be dropped whole, silently promoting a
  // restricted incremental run to an unrestricted full walk (M2).
  assertKnownFlags(argv, KNOWN_FLAGS, { cli: 'extract' });
  assertNoOperandsAfterTerminator(argv, { cli: 'extract', hint: 'Pass files via --files or --files-from.' });

  const raw = {
    root: process.cwd(), mode: 'full', includeDelegates: false, materialised: false,
    filesInline: null, filesFromPath: null,
  };
  const seen = new Set();
  for (let i = 2; i < argv.length && argv[i] !== '--'; i++) {
    i += applyToken(argv, i, raw, seen);
  }
  const { filesInline, filesFromPath, root, mode, includeDelegates, materialised } = raw;
  return { root, files: resolveFiles({ filesInline, filesFromPath }), mode, includeDelegates, materialised };
}
