/**
 * @fileoverview A repo's own skip list for the audit's duplicate-code check: `.audit-loop/duplication-skip.json`.
 *
 * The loader reads and validates the file (bounded read, atomic validation); the matcher applies it and remembers what each
 * rule took out, so a run can name every skipped file. It affects only the audit's duplicate-code check: `arch:drift`,
 * the `duplicate-copies.json` list and the size limit never see it. Plan: docs/plans/duplication-skip-paths.md.
 *
 * @module scripts/lib/audit/duplication-skip
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../child-process.mjs';
import { globMatch } from '../glob-match.mjs';

export const SKIP_FILE_REL = '.audit-loop/duplication-skip.json';
export const MAX_SKIP_FILE_BYTES = 64 * 1024;
export const MAX_SKIP_RULES = 50;
export const MAX_SKIP_PATH_CHARS = 200;
export const MIN_SKIP_REASON_CHARS = 10;

/** Control (Cc) and formatting (Cf) characters, plus the two line separators (Zl, Zp). */
const NON_PRINTING_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const NON_PRINTING_GLOBAL_RE = /[\p{Cc}\p{Cf}\u2028\u2029"\\]/gu;

/**
 * One renderer for every pattern, file name and problem text that reaches a log line: double-quoted, with `"`, `\`, and every
 * non-printing character escaped (`\u` + 4 hex), so a repo file name can neither split nor forge a line. JSON keeps raw values.
 * @param {unknown} value
 * @returns {string}
 */
export function renderDiagnosticValue(value) {
  const body = String(value).replace(NON_PRINTING_GLOBAL_RE, (ch) => {
    if (ch === '"' || ch === '\\') return `\\${ch}`;
    let out = '';
    for (let i = 0; i < ch.length; i++) out += `\\u${ch.charCodeAt(i).toString(16).padStart(4, '0')}`;
    return out;
  });
  return `"${body}"`;
}

const fold = (p) => String(p).replace(/\\/g, '/');

/** A problem about a pattern: the pattern itself is rendered, never printed raw. */
function patternProblem(index, rawPath, message) {
  return `entry ${index}: ${message} (${renderDiagnosticValue(rawPath)})`;
}

/** @returns {string|null} the reason a folded pattern is refused, or null */
function refusePath(folded) {
  if (folded.length === 0) return 'path is empty';
  if (folded.length > MAX_SKIP_PATH_CHARS) return `path is longer than ${MAX_SKIP_PATH_CHARS} characters`;
  if (NON_PRINTING_RE.test(folded)) return 'path holds a control or formatting character';
  if (folded.startsWith('/')) return 'path must be relative, not absolute';
  if (/^[A-Za-z]:/.test(folded)) return 'path must be relative, not start with a drive letter';
  const segments = folded.split('/');
  if (segments.some((s) => s === '')) return 'path has an empty segment';
  if (segments.some((s) => s === '.')) return 'path has a "." segment';
  if (segments.some((s) => s === '..')) return 'path has a ".." segment';
  if (segments.every((s) => /^[*?]+$/.test(s))) return 'path has no literal segment, so it would skip whole trees';
  return null;
}

/** Validate a parsed document. Every problem is collected; the caller applies no rule if there is any. */
function validate(doc) {
  const problems = [];
  const rules = [];
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return { rules, problems: ['file must be a JSON object'] };
  if (doc.schemaVersion !== 1) problems.push('schemaVersion must be 1');
  if (!Array.isArray(doc.skip)) {
    problems.push('"skip" must be an array');
    return { rules, problems };
  }
  if (doc.skip.length > MAX_SKIP_RULES) problems.push(`at most ${MAX_SKIP_RULES} rules are allowed, found ${doc.skip.length}`);
  doc.skip.forEach((entry, i) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(`entry ${i}: must be an object with "path" and "reason"`); return; }
    let good = true;
    if (typeof entry.path !== 'string') { problems.push(`entry ${i}: "path" must be a string`); good = false; }
    if (typeof entry.reason !== 'string') { problems.push(`entry ${i}: "reason" must be a string`); good = false; }
    if (!good) return;
    const reason = entry.reason.trim();
    if (reason.length < MIN_SKIP_REASON_CHARS) { problems.push(`entry ${i}: reason must be at least ${MIN_SKIP_REASON_CHARS} characters`); good = false; }
    const folded = fold(entry.path);
    const refused = refusePath(folded);
    if (refused) { problems.push(patternProblem(i, entry.path, refused)); good = false; }
    if (good) rules.push({ path: folded, reason });
  });
  return { rules, problems };
}

/**
 * Read the file without trusting it: lstat first (never opens a FIFO, device, directory or symlink), open non-blocking,
 * fstat the handle and refuse it again if it changed kind, then read at most 64 KB + 1 byte.
 * @returns {{kind:'absent'}|{kind:'problem', problem:string}|{kind:'ok', bytes:Buffer}}
 */
function readBounded(abs) {
  let st;
  try { st = fs.lstatSync(abs, { bigint: true }); } catch (err) {
    if (err?.code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'problem', problem: `could not read the file (${safeCode(err)})` };
  }
  if (!st.isFile()) return { kind: 'problem', problem: 'path is not a regular file (a directory, symlink, FIFO or device is refused)' };
  let fd = null;
  try {
    // O_NOFOLLOW where the platform has it: a symlink swapped in after the lstat makes the open fail instead of being followed.
    fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile()) return { kind: 'problem', problem: 'path is not a regular file (it changed while being opened)' };
    // Same file as the one lstat saw, on every platform (Windows has no O_NOFOLLOW): a swap between the two calls is refused.
    if (opened.dev !== st.dev || opened.ino !== st.ino) return { kind: 'problem', problem: 'path changed while being opened' };
    const buf = Buffer.alloc(MAX_SKIP_FILE_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
    }
    if (total > MAX_SKIP_FILE_BYTES) return { kind: 'problem', problem: `file is larger than ${MAX_SKIP_FILE_BYTES / 1024} KB` };
    return { kind: 'ok', bytes: buf.subarray(0, total) };
  } catch (err) {
    return { kind: 'problem', problem: `could not read the file (${safeCode(err)})` };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* the read result stands */ } }
  }
}

const safeCode = (err) => String(err?.code ?? 'ERROR').replace(/[^A-Za-z0-9_]/g, '').slice(0, 20) || 'ERROR';

/** The one git call: argv plus optional stdin, `{ok, stdout}`. Injected in tests. */
function defaultGit(repoRoot, args, input) {
  const r = spawnSync('git', args, { cwd: repoRoot, input, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0) return { ok: false };
  return { ok: true, stdout: String(r.stdout ?? '') };
}

/**
 * Is the exact bytes read the blob HEAD holds for the path? `ls-tree` says what HEAD has; `hash-object --stdin --path` hashes the
 * bytes read the way git would store them (clean and EOL filters applied, so a CRLF checkout still reads as committed).
 * @returns {'committed'|'differs-from-HEAD'|'not-in-HEAD'|'unknown'}
 */
function gitStateOf(git, bytes) {
  let tree;
  try { tree = git(['ls-tree', 'HEAD', '--', SKIP_FILE_REL], undefined); } catch { return 'unknown'; }
  if (!tree?.ok) return 'unknown';
  const out = tree.stdout.trim();
  if (out === '') return 'not-in-HEAD';
  const m = /^\d+ blob ([0-9a-f]{40,64})\t/.exec(out);
  if (!m) return 'unknown';
  let hashed;
  try { hashed = git(['hash-object', '--stdin', `--path=${SKIP_FILE_REL}`], bytes); } catch { return 'unknown'; }
  if (!hashed?.ok) return 'unknown';
  return hashed.stdout.trim() === m[1] ? 'committed' : 'differs-from-HEAD';
}

/**
 * Read and validate the repo's skip list.
 *
 * Absent (ENOENT) is no rules and no problem. Validation is atomic: any problem at all means NO rule is applied and the wave
 * runs as if the file were absent.
 *
 * @param {string} repoRoot
 * @param {{git?: (args: string[], input?: Buffer) => {ok: boolean, stdout?: string}}} [opts] - `git` is injected in tests
 * @returns {{rules: {path:string, reason:string}[], problems: string[],
 *   config: {path:string, sha256:string|null, gitState:'absent'|'committed'|'differs-from-HEAD'|'not-in-HEAD'|'unknown'}}}
 */
export function loadDuplicationSkipRules(repoRoot, { git } = {}) {
  const run = git || ((args, input) => defaultGit(repoRoot, args, input));
  const read = readBounded(path.join(repoRoot, SKIP_FILE_REL));
  if (read.kind === 'absent') return { rules: [], problems: [], config: { path: SKIP_FILE_REL, sha256: null, gitState: 'absent' } };
  if (read.kind === 'problem') return { rules: [], problems: [read.problem], config: { path: SKIP_FILE_REL, sha256: null, gitState: 'unknown' } };

  const config = {
    path: SKIP_FILE_REL,
    sha256: crypto.createHash('sha256').update(read.bytes).digest('hex'),
    gitState: gitStateOf(run, read.bytes),
  };
  let doc;
  try { doc = JSON.parse(read.bytes.toString('utf8')); } catch { return { rules: [], problems: ['file is not valid JSON'], config }; }
  const { rules, problems } = validate(doc);
  return { rules: problems.length > 0 ? [] : rules, problems, config };
}

/**
 * @param {{path:string, reason:string}[]} rules
 * @returns {{matches: (rel: string) => boolean, hits: () => {path:string, reason:string, fileCount:number, files:string[], truncated:boolean}[]}}
 */
/** Per rule, the most file names kept in the result. The count stays exact; a list cut here says so. */
export const MAX_FILES_PER_RULE = 1000;

export function createSkipMatcher(rules) {
  // Memory is bounded per rule: an exact count, and at most MAX_FILES_PER_RULE names kept (the first ones offered, in walk order).
  // A path offered twice (changed-file loop and repo walk) is matched once: `seen` remembers the answer.
  const entries = (rules || []).map((r) => ({ ...r, count: 0, files: [] }));
  const seen = new Map();
  return {
    matches(rel) {
      const p = fold(rel);
      if (seen.has(p)) return seen.get(p);
      let any = false;
      for (const e of entries) {
        if (globMatch(e.path, p)) {
          e.count++;
          if (e.files.length < MAX_FILES_PER_RULE) e.files.push(p);
          any = true;
        }
      }
      seen.set(p, any);
      return any;
    },
    hits() {
      return entries.map((e) => ({
        path: e.path, reason: e.reason, fileCount: e.count, files: [...e.files].sort(), truncated: e.count > e.files.length,
      }));
    },
  };
}
