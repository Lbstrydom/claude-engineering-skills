/**
 * @fileoverview The reads behind `arch:drift`'s verdict, and the one place its status is decided
 * (docs/plans/drift-new-copies-rule.md sections 2.2 to 2.4, 2.7). Used by the CLI and by the
 * architecture map, so the two cannot disagree.
 *
 * Nothing here exits or throws for a data problem: each function returns a result with a
 * reason, and the caller decides what to do with it.
 *
 * @module scripts/lib/symbol-index/drift-verdict
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../child-process.mjs';
import { gitShowFileAtRevision, isSafeGitRevision } from '../vcs.mjs';
import { sanitizeGitEnv } from '../git-env-sanitize.mjs';
import { atomicWriteFileSync, canonicalizeEol } from '../file-io.mjs';
import {
  COPIES_LIST_PATH, LARGE_COPY_MIN_LINES, qualifyClusters, parseCopiesList, assessCopies, nextCopiesList, serializeCopiesList,
} from './copy-baseline.mjs';

/** Closed status set, shared by `arch:drift` and the map (which renames UNKNOWN to INSUFFICIENT_DATA). */
export const DRIFT_STATUS = Object.freeze({ GREEN: 'GREEN', AMBER: 'AMBER', RED: 'RED', UNKNOWN: 'UNKNOWN' });

/** Rows asked of each group read. A read that returns this many is treated as cut off. Largest seen today: 248. */
export const COPY_READ_LIMIT = 5000;

/** Today's score rule, unchanged. */
export function classifyScore(score, threshold) {
  if (score <= threshold * 0.5) return DRIFT_STATUS.GREEN;
  if (score <= threshold) return DRIFT_STATUS.AMBER;
  return DRIFT_STATUS.RED;
}

/**
 * The one place the status is decided.
 *
 * - `score` mode (no recorded list): today's rule; a missing or non-finite score is UNKNOWN.
 * - `list` mode: RED on any new copy, or when 2 x layering violations is above the threshold.
 *   Otherwise GREEN only when BOTH the score and the layering count are finite; else UNKNOWN.
 *
 * @param {{mode: 'score'|'list', newCopies?: number, violations?: unknown, score?: unknown, threshold: number}} a
 * @returns {{status: string, exitCode: 0|1|3}}
 */
export function decideDriftStatus({ mode, newCopies = 0, violations, score, threshold }) {
  const scoreOk = typeof score === 'number' && Number.isFinite(score);
  if (mode === 'score') {
    const status = scoreOk ? classifyScore(score, threshold) : DRIFT_STATUS.UNKNOWN;
    return { status, exitCode: status === DRIFT_STATUS.RED ? 1 : 0 };
  }
  const violationsOk = typeof violations === 'number' && Number.isFinite(violations);
  if (newCopies > 0 || (violationsOk && 2 * violations > threshold)) return { status: DRIFT_STATUS.RED, exitCode: 1 };
  if (scoreOk && violationsOk) return { status: DRIFT_STATUS.GREEN, exitCode: 0 };
  // Exit 0 would let a weekly wrapper close its alert on a result that was not measured.
  return { status: DRIFT_STATUS.UNKNOWN, exitCode: 3 };
}

// ── reading the list at the snapshot's commit ───────────────────────────────

/** Run git in `root`'s own repository: a hook's GIT_DIR or GIT_INDEX_FILE must not point it at another one. */
function runGit(root, args, maxBuffer = 20 * 1024 * 1024) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer, env: sanitizeGitEnv(root) });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: String(r.stderr).trim().split('\n')[0] || `git exited ${r.status}` };
  return { ok: true, stdout: String(r.stdout) };
}

const showAtRevision = (root, revision, filePath) => gitShowFileAtRevision(root, revision, filePath, { env: sanitizeGitEnv(root) });
const unsafe = (revision) => ({ ok: false, error: `unsafe revision ${JSON.stringify(String(revision)).slice(0, 60)}` });

/**
 * Does `filePath` exist at `revision`? Separate from the read itself, because
 * `gitShowFileAtRevision` returns one error shape for "no such path" and for several git failures,
 * and only the first means "this repo has no list".
 * @returns {{ok: true, exists: boolean} | {ok: false, error: string}}
 */
export function gitPathAtRevision(root, revision, filePath) {
  if (!isSafeGitRevision(revision)) return unsafe(revision);
  const r = runGit(root, ['ls-tree', '--name-only', '-z', revision, '--', filePath]);
  return r.ok ? { ok: true, exists: r.stdout.split('\0').includes(filePath) } : r;
}

/** Every path at `revision`, in one git call (the rename hints ask about many). */
export function gitPathsAtRevision(root, revision) {
  if (!isSafeGitRevision(revision)) return unsafe(revision);
  const r = runGit(root, ['ls-tree', '-r', '--name-only', '-z', revision], 100 * 1024 * 1024);
  return r.ok ? { ok: true, paths: new Set(r.stdout.split('\0').filter(Boolean)) } : r;
}

/** The file as the git index holds it (staged), or null when it is not there. */
export function gitIndexFile(root, filePath) {
  const ls = runGit(root, ['ls-files', '--stage', '-z', '--', filePath]);
  if (!ls.ok) return ls;
  if (ls.stdout.trim() === '') return { ok: true, content: null };
  const show = runGit(root, ['show', `:${filePath}`]);
  return show.ok ? { ok: true, content: show.stdout } : show;
}

/**
 * @typedef {{state: 'absent'}
 *   | {state: 'present', text: string, list: {schemaVersion: number, copies: Array}}
 *   | {state: 'invalid', reason: string}
 *   | {state: 'unreadable', reason: string}} ListRead
 */

/**
 * Read `.audit-loop/duplicate-copies.json` as committed at `commitSha`, never the working tree (D4).
 * A git failure is `unreadable`, never `absent`: it must not fall back to the score rule.
 * @returns {ListRead}
 */
export function readCopiesList({ root, commitSha, probe = gitPathAtRevision, show = showAtRevision }) {
  if (!commitSha) return { state: 'unreadable', reason: 'the snapshot records no commit to read the list at' };
  const there = probe(root, commitSha, COPIES_LIST_PATH);
  if (!there.ok) return { state: 'unreadable', reason: `git could not look up ${COPIES_LIST_PATH} at ${commitSha}: ${there.error}` };
  if (!there.exists) return { state: 'absent' };
  const shown = show(root, commitSha, COPIES_LIST_PATH);
  if (!shown.ok) return { state: 'unreadable', reason: `git could not read ${COPIES_LIST_PATH} at ${commitSha}: ${shown.error?.message ?? 'unknown error'}` };
  const parsed = parseCopiesList(shown.content);
  if (!parsed.ok) return { state: 'invalid', reason: parsed.reason };
  return { state: 'present', text: shown.content, list: parsed.list };
}

// ── reading the groups ─────────────────────────────────────────────────────

/**
 * Two reads against one `refreshId`: every group (floor 0) and the large ones (floor 6).
 * Anything short of two complete reads is a reason, never a partial answer.
 *
 * @param {{repoId: string, refreshId: string, getClusters: Function, limit?: number}} a
 * @returns {Promise<{ok: true, clusters: ReturnType<typeof qualifyClusters>}
 *   | {ok: false, reason: 'copies-read-failed'|'copies-list-truncated'|'store-not-migrated', detail: string}>}
 */
export async function measureCopies({ repoId, refreshId, getClusters, limit = COPY_READ_LIMIT }) {
  const read = (minLines) => getClusters({ repoId, refreshId, limit, minLines });
  let all;
  let large;
  try {
    all = await read(0);
    large = await read(LARGE_COPY_MIN_LINES);
  } catch (err) {
    if (err?.code === 'FLOOR_UNSUPPORTED') {
      return { ok: false, reason: 'store-not-migrated', detail: `the store lacks the floor function (${err.message}); apply the migration` };
    }
    return { ok: false, reason: 'copies-read-failed', detail: `reading the duplicate groups failed: ${err?.message ?? err}` };
  }
  if (!Array.isArray(all) || !Array.isArray(large)) {
    return { ok: false, reason: 'copies-read-failed', detail: 'a group read did not return a list' };
  }
  if (all.length >= limit || large.length >= limit) {
    return { ok: false, reason: 'copies-list-truncated', detail: `a group read returned ${Math.max(all.length, large.length)} rows, its limit of ${limit}; the list is not proven complete` };
  }
  try {
    return { ok: true, clusters: qualifyClusters(all, large) };
  } catch (err) {
    return { ok: false, reason: 'copies-read-failed', detail: `a group row had an unexpected shape: ${err.message}` };
  }
}

/**
 * Prove the index current is the caller's job. This reads the list, then branches (section 2.7):
 *  - no list: `absent`, and the group reads are NOT made (unless `readGroupsWhenAbsent`),
 *    so an old store cannot turn a working check into an unmeasured one;
 *  - a list: read the groups, assess, and return the assessment;
 *  - anything unreadable: `unmeasured` or `invalid`, each with its own reason.
 *
 * @returns {Promise<
 *   {kind: 'absent', clusters?: object}
 * | {kind: 'invalid', reason: string}
 * | {kind: 'unmeasured', reason: string, detail: string}
 * | {kind: 'list', listRead: object, clusters: object, assessment: ReturnType<typeof assessCopies>}>}
 */
export async function loadCopies({
  root, commitSha, repoId, refreshId, getClusters, readGroupsWhenAbsent = false,
  readList = readCopiesList, listPaths = gitPathsAtRevision, limit,
}) {
  const listRead = readList({ root, commitSha });
  if (listRead.state === 'unreadable') return { kind: 'unmeasured', reason: 'copies-list-unreadable', detail: listRead.reason };
  if (listRead.state === 'invalid') return { kind: 'invalid', reason: listRead.reason };
  if (listRead.state === 'absent' && !readGroupsWhenAbsent) return { kind: 'absent' };
  const m = await measureCopies({ repoId, refreshId, getClusters, ...(limit ? { limit } : {}) });
  if (!m.ok) return { kind: 'unmeasured', reason: m.reason, detail: m.detail };
  if (listRead.state === 'absent') return { kind: 'absent', clusters: m.clusters };
  // Read once, and only when a hint is needed. A failure counts as "exists": the hint is advice and must never change a result.
  let tree = null;
  const fileExists = (f) => {
    tree ??= listPaths(root, commitSha);
    return tree.ok ? tree.paths.has(f) : true;
  };
  const assessment = assessCopies({ clusters: m.clusters, list: listRead.list, fileExists });
  return { kind: 'list', listRead, clusters: m.clusters, assessment };
}

// ── --update-copies-list ───────────────────────────────────────────────────

/** Limits for the refusal message; `arch:drift --json` has every new copy. */
const REFUSAL_MAX_GROUPS = 20;
const REFUSAL_MAX_FILES = 10;
const cut = (items, max, show, more) => [...items.slice(0, max).map(show), ...(items.length > max ? [more(items.length - max)] : [])];

const canon = (text) => (text === null ? null : canonicalizeEol(Buffer.from(text, 'utf8')).toString('utf8'));
const label = (t) => (t === null ? 'absent' : 'present');

function readDisk(file) {
  try {
    return { ok: true, content: fs.readFileSync(file, 'utf8') };
  } catch (err) {
    if (err.code === 'ENOENT') return { ok: true, content: null };
    return { ok: false, error: err.message };
  }
}

/**
 * Write the list from one snapshot. Refuses (and leaves the file untouched) unless the list on disk,
 * in the git index and at the snapshot's commit are the same, or all three are absent; and refuses
 * while any copy is new, because the tool only ever shrinks a list (D5).
 *
 * @param {{root: string, loaded: Awaited<ReturnType<typeof loadCopies>>, readIndex?: Function, readOnDisk?: Function, write?: Function}} a
 * @returns {{ok: true, changed: boolean, entries: number, created: boolean}
 *   | {ok: false, message: string}}
 */
export function updateCopiesList({ root, loaded, readIndex = gitIndexFile, readOnDisk = readDisk, write = atomicWriteFileSync }) {
  if (loaded.kind !== 'list' && !(loaded.kind === 'absent' && loaded.clusters)) return { ok: false, message: 'the groups were not read, so there is nothing to record' };
  const file = path.join(root, COPIES_LIST_PATH);
  const onDisk = readOnDisk(file);
  if (!onDisk.ok) return { ok: false, message: `cannot read ${COPIES_LIST_PATH}: ${onDisk.error}` };
  const staged = readIndex(root, COPIES_LIST_PATH);
  if (!staged.ok) return { ok: false, message: `git could not read ${COPIES_LIST_PATH} from its index: ${staged.error}` };
  const atCommit = loaded.kind === 'list' ? loaded.listRead.text : null;
  const three = { 'on disk': canon(onDisk.content), 'in the git index': canon(staged.content), "at the snapshot's commit": canon(atCommit) };
  const values = Object.values(three);
  if (!values.every((v) => v === values[0])) {
    const where = Object.entries(three).map(([k, v]) => `${k}: ${label(v)}`).join('; ');
    const [disk, index, commit] = values;
    let why = 'someone has edited the list, or the snapshot is older than the list';
    if (index === commit && disk !== index) why = 'the list on disk was created or edited and is not committed';
    else if (disk === index && index !== commit) why = "the list is staged or committed but the snapshot's commit has another: refresh the index on the default branch first";
    else if (disk === commit && disk !== index) why = 'the list is staged with changes that are not in the working tree or the snapshot';
    return { ok: false, message: `refusing to overwrite ${COPIES_LIST_PATH} (${where}) — ${why}. Nothing was written.` };
  }

  const created = loaded.kind === 'absent';
  const next = created
    ? nextCopiesList(null, null, loaded.clusters)
    : nextCopiesList(loaded.assessment, loaded.listRead.list);
  if (!next.ok) {
    const lines = cut(next.new, REFUSAL_MAX_GROUPS, (n) => `  - ${n.kind} ${n.name}: ${cut(n.newFiles, REFUSAL_MAX_FILES, (f) => f, (k) => `and ${k} more files`).join(', ')}`, (k) => `  - and ${k} more groups`);
    return { ok: false, message: `refusing to add to ${COPIES_LIST_PATH}: ${next.new.length} new copy group(s). The tool only shrinks the list; deal with them or add one entry by hand in review:\n${lines.join('\n')}\nNothing was written.` };
  }
  const bytes = serializeCopiesList(next.list);
  if (onDisk.content === bytes) return { ok: true, changed: false, entries: next.list.copies.length, created };
  const readable = parseCopiesList(bytes);
  if (!readable.ok) return { ok: false, message: `refusing to write ${COPIES_LIST_PATH}: the next run could not read it (${readable.reason}). Nothing was written.` };
  // Last look before replacing: the git reads above take time, and an edit made meanwhile must survive.
  const now = readOnDisk(file);
  if (!now.ok || now.content !== onDisk.content) return { ok: false, message: `refusing to overwrite ${COPIES_LIST_PATH}: it changed while this command was running. Nothing was written.` };
  write(file, bytes);
  return { ok: true, changed: true, entries: next.list.copies.length, created };
}
