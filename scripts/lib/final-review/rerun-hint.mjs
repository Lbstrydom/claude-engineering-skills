/**
 * @fileoverview The next command for a PARTIAL unbatched final review (upstream 2c7f5d78).
 *
 * An unbatched review whose code coverage is PARTIAL names files the reviewer never saw, but the remedy used to be a prose
 * hint. This builds the exact `--batch` rerun, as a structured `argv` plus a shell-safe rendering, and states which files were
 * never shown. It adds to the RESULT (`_rerun`) and to stderr; stdout (the JSON, or the `--out` one-line summary) is unchanged.
 *
 * The rerun never overwrites the PARTIAL result that explains it: `--out` is rewritten to a sibling `<stem>-batched.json`
 * (numeric suffix on a collision; `.audit/final-review-batched-<epoch>.json` when there was no `--out`), and `--no-clobber`
 * makes the write exclusive, so a competing rerun fails instead of replacing a result.
 *
 * @module scripts/lib/final-review/rerun-hint
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPath } from '../sensitive-paths.mjs';

// Where the CLI sits beside this module. Not a literal `scripts/…`: a consumer holds the tooling under `scripts/.claude-skills/`.
const CLI = fileURLToPath(new URL('../../gemini-review.mjs', import.meta.url));
const scriptFrom = (cwd) => path.relative(cwd, CLI).split(path.sep).join('/');

const BARE = /^[A-Za-z0-9_./:=@%+-]+$/;
const shq = (s) => (BARE.test(s) ? s : `'${String(s).replaceAll("'", "'\\''")}'`);

/** First free sibling path: `<stem>-batched.json`, then `<stem>-batched-2.json`, … Pure given `exists`. */
export function batchedOutPath(outFile, { exists = fs.existsSync, epoch = Date.now() } = {}) {
  if (!outFile) return `.audit/final-review-batched-${epoch}.json`;
  const ext = path.extname(outFile);
  const stem = outFile.slice(0, outFile.length - ext.length);
  let candidate = `${stem}-batched${ext || '.json'}`;
  for (let n = 2; exists(candidate); n++) candidate = `${stem}-batched-${n}${ext || '.json'}`;
  return candidate;
}

/** `--no-clobber` with an existing `--out`: the message to refuse with, BEFORE any model call is paid for. Else null. */
export function refuseExistingOut(outFile, noClobber, exists = fs.existsSync) {
  return noClobber && outFile && exists(outFile) ? `--no-clobber: ${outFile} already exists; refusing before the review is paid for (choose another --out)` : null;
}

/** Per-file "never shown" rows from a coverage record; a sensitive path is never named. */
export function neverShownOf(coverage) {
  const rows = [];
  for (const f of coverage?.changedNotReceived ?? []) rows.push({ path: f.path, unread: null, outcome: f.outcome });
  for (const f of coverage?.changedUnread ?? []) rows.push({ path: f.path, unread: f.unread, outcome: f.outcome });
  const seen = new Set();
  return rows.filter((r) => classifyPath(r.path) !== 'sensitive' && !seen.has(r.path) && seen.add(r.path));
}

/**
 * @param {string[]} args argv after the script path, starting with the mode (`review`)
 * @param {object|null} coverage `result._envelope.codeCoverage`
 * @param {{cwd?: string, exists?: Function, epoch?: number}} [opts] `cwd`: where the printed command will be run
 * @returns {null | {argv: string[], command: string, outFile: string, neverShown: object[]}} null unless coverage is PARTIAL
 */
export function buildRerunHint(args, coverage, opts = {}) {
  if (coverage?.state !== 'partial') return null;
  const argv = [...args];
  const oi = argv.indexOf('--out');
  const outFile = batchedOutPath(oi >= 0 ? argv[oi + 1] : null, opts);
  if (oi >= 0) argv[oi + 1] = outFile; else argv.push('--out', outFile);
  if (!argv.includes('--batch')) argv.push('--batch');
  if (!argv.includes('--no-clobber')) argv.push('--no-clobber');
  const full = ['node', scriptFrom(opts.cwd ?? process.cwd()), ...argv];
  return { argv: full, command: full.map(shq).join(' '), outFile, neverShown: neverShownOf(coverage) };
}

/**
 * Stamp `result._rerun` and print the human rendering to stderr. No-op unless PARTIAL. Never throws.
 * @returns {boolean} whether a hint was attached
 */
export function attachRerunHint(result, { args, ...opts }) {
  try {
    const hint = buildRerunHint(args, result?._envelope?.codeCoverage, opts);
    if (!hint) return false;
    result._rerun = hint;
    const shown = hint.neverShown.slice(0, 8).map((r) => (r.unread == null ? r.path : `${r.path} (${r.unread} line(s))`)).join(', ');
    process.stderr.write(`  [final-review] PARTIAL coverage${shown ? ` — never shown: ${shown}${hint.neverShown.length > 8 ? ` (+${hint.neverShown.length - 8} more)` : ''}` : ''}\n`
      + `  [final-review] review the rest in batches (the PARTIAL result stays at its own --out):\n    ${hint.command}\n`);
    return true;
  } catch (err) {
    // Hint generation is non-fatal, but never silent: the review verdict stands, and the failure is visible and recorded.
    if (result) result._rerunError = String(err?.message ?? err);
    process.stderr.write(`  [final-review] could not build the --batch rerun hint: ${err?.message ?? err}\n`);
    return false;
  }
}
