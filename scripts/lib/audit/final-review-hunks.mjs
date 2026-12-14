/**
 * @fileoverview Hunk evidence for the FINAL REVIEW: where each changed file's change is, so the envelope can render
 * changed files as hunk windows and count the changed lines the reviewer never saw
 * (docs/plans/final-review-hunk-windows.md D1).
 *
 * The final reviewer runs as its own process over a transcript; it never saw the audit's diff. The audit's R1 round
 * stamps the commit its `--scope diff` change set was measured against (`_diffBase`, `finalize-outcomes.mjs`), the
 * transcript carries round results verbatim, and this module rebuilds the diff from that base with the SAME git reader
 * (`readChangeDiff`, `git diff -U0 <base>` against the working tree — what the reviewer renders) and hands it to the SAME
 * evidence rule (`buildHunkMap`). That rule trusts a file's hunks only when the diff's post-image blob id is the file's
 * current `git hash-object` — checked lazily, as the reader reaches the file — so an edit between the diff and the render
 * demotes the file to wholly changed instead of misplacing its window (code audit R1-M1). A changed file the diff does
 * not describe is wholly changed, never clean.
 *
 * Lives under `scripts/lib/audit/` (audit-orchestration) because it needs `change-record.mjs` / `hunk-evidence.mjs`;
 * the shared-lib renderer and coverage modules receive only the resulting `hunksFor` function.
 *
 * @module scripts/lib/audit/final-review-hunks
 */

import { execFileSync } from '../child-process.mjs';
import path from 'node:path';
import { readChangeDiff } from './change-record.mjs';
import { buildHunkMap } from './hunk-evidence.mjs';
import { normalizePath, safeReadFile } from '../file-io.mjs';
import { isFullObjectId } from '../finalize-outcomes.mjs';
import { parseNameStatusZ } from './file-coverage.mjs';

/**
 * Local line-count reads go through the reader's own boundary (repo-contained, realpath-checked, never sensitive):
 * `changed_files` is transcript-supplied, so a path outside the checkout is never opened here (code audit R1-M2).
 */
const boundedReadText = (p) => safeReadFile(p, path.resolve('.'))?.content ?? null;

/**
 * Deletion evidence matches on the path EXACTLY as git reported it (code audit R1-H4/H7): `changed_files` comes from git
 * too, and on a case-sensitive checkout a deleted `Foo.mjs` must never confirm a missing `foo.mjs` — the `normalizePath`
 * lowercasing is a matching key that would fold the two (batching.mjs `pathKey`, same reasoning).
 */
const keyOf = (p) => p;

/**
 * The diff base the transcript's rounds recorded: the EARLIEST round carrying a full hex object id. R1 is the round that
 * resolves the `--scope diff` snapshot; later rounds run on explicit `--changed` lists and stamp none. Any other value is
 * ignored — it came from a file and would reach `git diff` as an argument.
 *
 * @param {object} transcript
 * @returns {string|null}
 */
export function transcriptDiffBase(transcript) {
  const rounds = Array.isArray(transcript?.rounds) ? transcript.rounds : [];
  for (const r of rounds) if (isFullObjectId(r?._diffBase)) return r._diffBase;
  return null;
}

/**
 * Which changed paths git reports DELETED (upstream aeaca1fd). The coverage summary treats a path as a confirmed deletion
 * only when this says so AND the file is absent on disk — absence alone is a gap, not a deletion.
 *
 * ONE reading: `git diff <base>` (committed, staged and unstaged deletions since the audit's diff base) when a base was
 * recorded — and then ONLY that, since a path added after the base and removed again was never deleted relative to it
 * (plan audit R2-H3); `git diff HEAD` (working-tree deletions) only when no base was recorded. `--no-renames`, so a
 * rename's old path reads `D`. A failed read confirms nothing — unknown is "not deleted", the direction that shows the gap.
 *
 * @param {{base?: string|null, changedFiles?: string[], run?: Function}} input
 * @returns {{isDeleted: (p: string) => boolean, deleted: string[]}}
 */
export function resolveFinalReviewDeletions({ base = null, changedFiles = [], run = execFileSync } = {}) {
  const changed = new Set((Array.isArray(changedFiles) ? changedFiles : []).filter((p) => typeof p === 'string' && p).map(keyOf));
  const found = new Set();
  const rev = isFullObjectId(base) ? base : 'HEAD';
  try {
    const out = String(run('git', ['diff', '--name-status', '-z', '--no-renames', rev, '--'], {
      encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 64 * 1024 * 1024,
    }) ?? '');
    for (const r of parseNameStatusZ(out)) if (r.changeKind === 'deleted' && changed.has(keyOf(r.path))) found.add(keyOf(r.path));
  } catch { /* unknown: nothing confirmed */ }
  return { isDeleted: (p) => typeof p === 'string' && found.has(keyOf(p)), deleted: [...found] };
}

/** Deferred until the coverage summary first asks about a path it did not render: no unrendered path, no git call. */
function lazyDeletions(input) {
  let resolved = null;
  return (p) => (resolved ??= resolveFinalReviewDeletions(input)).isDeleted(p);
}

/**
 * @param {{transcript: object, changedFiles: string[], run?: Function, readText?: Function, hashFile?: Function,
 *   warn?: Function}} input
 * @returns {{evidence: 'expected'|'not-applicable', base: string|null, reason: string,
 *   hunksFor: ((p: string) => Array<{startLine: number, lineCount: number}>|null)|null, isDeleted: (p: string) => boolean}}
 */
export function resolveFinalReviewHunks({
  transcript, changedFiles = [], run = execFileSync, readText = boundedReadText, hashFile,
  warn = (l) => process.stderr.write(l),
} = {}) {
  const changed = (Array.isArray(changedFiles) ? changedFiles : []).filter((p) => typeof p === 'string' && p.length > 0);
  const none = (reason) => ({ evidence: 'not-applicable', base: null, reason, hunksFor: null, isDeleted: () => false });
  if (changed.length === 0) return none('no changed files declared');
  const base = transcriptDiffBase(transcript);
  if (!base) return { ...none('no diff base recorded in the transcript rounds'), isDeleted: lazyDeletions({ changedFiles: changed, run }) };

  // Untracked changed files have no diff section: they are wholly new, which is exactly what the hunk map's fallback
  // gives them — so their fallback line is not a degradation worth reporting.
  let untracked = new Set();
  try {
    const out = String(run('git', ['ls-files', '--others', '--exclude-standard', '-z'], {
      encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 64 * 1024 * 1024,
    }) ?? '');
    untracked = new Set(out.split('\0').filter(Boolean).map((p) => normalizePath(p).replace(/\\/g, '/')));
  } catch { /* unknown: those files take the wholly-changed fallback, and say so */ }
  const isUntracked = (p) => untracked.has(normalizePath(p).replace(/\\/g, '/'));

  const diffMap = readChangeDiff({ baseSha: base, run });
  const map = buildHunkMap({
    // A failed diff is an EMPTY supplied diff: evidence stays expected and every changed file is wholly changed.
    diffMap: diffMap ?? new Map(), changed, coverageChanged: null, readText,
    ...(hashFile ? { hashFile } : {}),
    // Exact path + reason, never a substring of the human line (code audit R2): only the missing-diff-section fallback
    // of a file KNOWN untracked is expected; a stale or unhashable tracked file is always reported.
    warn: (line, meta) => {
      const expected = meta && isUntracked(meta.path) && (meta.code === 'absent-from-diff' || meta.code === 'no-usable-diff');
      if (!expected) warn(line);
    },
  });
  return {
    evidence: map.evidence,
    base,
    reason: diffMap
      ? `hunks from git diff ${base.slice(0, 12)}..worktree, post-image verified`
      : `git diff ${base.slice(0, 12)} unreadable — changed files treated as wholly changed`,
    hunksFor: map.applicable ? map.hunksFor : null,
    isDeleted: lazyDeletions({ base, changedFiles: changed, run }),
  };
}
