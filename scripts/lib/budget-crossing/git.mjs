/**
 * @fileoverview The git reads the second-crossing rule needs, over one injected runner so tests can count and fake
 * subprocesses. Every helper throws `GitReadError` on a failure that is not a defined absence; the caller turns that
 * into `unmeasured`, never into "nothing found". Plan: docs/plans/budget-second-crossing.md §2.2.
 * @module scripts/lib/budget-crossing/git
 */
import { spawnSync } from '../child-process.mjs';
import { isSafeGitRevision } from '../vcs.mjs';

export class GitReadError extends Error {}

const MAX_BUFFER = 512 * 1024 * 1024;
const ZERO = /^0+$/;

/**
 * @typedef {(args: string[], opts?: {input?: Buffer|string, timeoutMs?: number}) => {ok: boolean, stdout: Buffer, stderr: string}} RunGit
 */

/** @param {string} cwd @returns {RunGit} */
export function defaultRunGit(cwd) {
  return (args, { input, timeoutMs } = {}) => {
    const r = spawnSync('git', args, { cwd, input, maxBuffer: MAX_BUFFER, windowsHide: true, ...(timeoutMs ? { timeout: Math.max(1, Math.ceil(timeoutMs)) } : {}) });
    const timedOut = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM';
    return {
      ok: r.status === 0 && !r.error,
      stdout: r.stdout ?? Buffer.alloc(0),
      stderr: timedOut ? 'timed out (time limit)' : String(r.stderr ?? r.error?.message ?? ''),
    };
  };
}

/** @param {RunGit} run @param {string[]} args @returns {string} */
export function gitText(run, args) {
  const r = run(args);
  if (!r.ok) throw new GitReadError(`git ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim().split('\n')[0] || 'no output'}`);
  return r.stdout.toString('utf8');
}

/** @param {RunGit} run */
export function isShallow(run) {
  return gitText(run, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
}

/** A full commit id for a revision; refuses anything that is not a plain revision. */
export function resolveCommit(run, rev) {
  if (!isSafeGitRevision(rev)) throw new GitReadError(`not a safe git revision: ${JSON.stringify(rev)}`);
  return gitText(run, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
}

export function mergeBase(run, a, b) {
  return gitText(run, ['merge-base', a, b]).trim();
}

/** Committer date (strict ISO 8601) of a commit. */
export function commitDate(run, sha) {
  return gitText(run, ['show', '-s', '--format=%cI', sha]).trim();
}

/**
 * Every tracked file at a revision with its blob id.
 * @returns {Map<string, string>} path → blob id
 */
export function lsTree(run, rev) {
  const out = gitText(run, ['ls-tree', '-r', '-z', '--full-tree', rev]);
  const map = new Map();
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    const [, type, id] = rec.slice(0, tab).split(' ');
    if (type === 'blob') map.set(rec.slice(tab + 1), id);
  }
  return map;
}

/**
 * The tree entry at exactly one literal path, with its mode, so a caller can tell a regular file from a symlink
 * (both are blobs). `--full-tree` makes the path repo-root relative; the returned path must equal the requested one.
 * @returns {{mode: string, type: string, id: string}|null} null when the revision holds nothing at that path
 */
export function entryAt(run, rev, path) {
  const out = gitText(run, ['ls-tree', '-z', '--full-tree', rev, '--', `:(literal)${path}`]);
  for (const rec of out.split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0 || rec.slice(tab + 1) !== path) continue;
    const [mode, type, id] = rec.slice(0, tab).split(' ');
    return { mode, type, id };
  }
  return null;
}

/**
 * Read many blobs in ONE subprocess (`git cat-file --batch`). A missing object is an error, not an empty file.
 * @param {RunGit} run
 * @param {Iterable<string>} ids
 * @returns {Map<string, Buffer>}
 */
export function readBlobs(run, ids) {
  const want = [...new Set([...ids].filter((id) => id && !ZERO.test(id)))];
  const map = new Map();
  if (!want.length) return map;
  const r = run(['cat-file', '--batch'], { input: `${want.join('\n')}\n` });
  if (!r.ok) throw new GitReadError(`git cat-file --batch failed: ${r.stderr.trim()}`);
  const buf = r.stdout;
  let pos = 0;
  for (const id of want) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) throw new GitReadError('git cat-file --batch: truncated output');
    const header = buf.subarray(pos, nl).toString('utf8').split(' ');
    if (header[1] === 'missing' || header.length < 3) throw new GitReadError(`git object missing: ${id}`);
    const size = Number(header[2]);
    map.set(id, buf.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return map;
}

/**
 * Changed files between two commits, renames split into delete + add.
 * @returns {Array<{status: string, path: string, oldBlob: string|null, newBlob: string|null}>}
 */
export function diffRaw(run, a, b) {
  const out = gitText(run, ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', a, b]);
  const parts = out.split('\0');
  const rows = [];
  for (let i = 0; i < parts.length - 1; i += 2) {
    const meta = parts[i].replace(/^:/, '').split(' ');
    if (meta.length < 5) continue;
    rows.push({
      status: meta[4][0], path: parts[i + 1],
      oldBlob: ZERO.test(meta[2]) ? null : meta[2], newBlob: ZERO.test(meta[3]) ? null : meta[3],
    });
  }
  return rows;
}

/**
 * Renames git pairs (one to one, edited moves included) between two commits.
 * @returns {Array<{from: string, to: string}>}
 */
export function renames(run, a, b) {
  const out = gitText(run, ['diff', '-M', '--name-status', '-z', a, b]);
  const parts = out.split('\0');
  const rows = [];
  for (let i = 0; i < parts.length - 1;) {
    const status = parts[i];
    if (/^[RC]\d*$/.test(status)) {
      if (status[0] === 'R') rows.push({ from: parts[i + 1], to: parts[i + 2] });
      i += 3;
    } else i += 2;
  }
  return rows;
}

/** Every commit message in `a..b`, joined. */
export function commitMessages(run, a, b) {
  return gitText(run, ['log', '--format=%B%x00', `${a}..${b}`]).replaceAll('\0', '\n');
}

/**
 * First-parent history of one file on a branch: each commit's committer date and the file's blob before and after.
 * Two subprocesses whatever the history length (this one, then one `readBlobs`).
 * @returns {Array<{sha: string, date: string, oldBlob: string|null, newBlob: string|null}>} newest first
 */
export function fileHistory(run, rev, path) {
  const out = gitText(run, ['log', '--first-parent', '--diff-merges=first-parent', '--raw', '--no-abbrev',
    '--format=%x01%H%x09%cI', rev, '--', path]);
  const rows = [];
  for (const chunk of out.split('\x01').slice(1)) {
    const lines = chunk.split('\n');
    const [sha, date] = lines[0].split('\t');
    const raw = lines.find((l) => l.startsWith(':'));
    if (!raw) continue;
    const meta = raw.slice(1, raw.indexOf('\t')).split(' ');
    rows.push({ sha, date: date.trim(), oldBlob: ZERO.test(meta[2]) ? null : meta[2], newBlob: ZERO.test(meta[3]) ? null : meta[3] });
  }
  return rows;
}
