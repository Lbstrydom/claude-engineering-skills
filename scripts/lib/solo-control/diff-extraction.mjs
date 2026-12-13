/**
 * @fileoverview Which commit or audited tree a unit names, and the diff that may be sent out for it (sensitive paths withheld).
 *
 * @module scripts/lib/solo-control/diff-extraction
 */
import { REPO_ROOTS, tryGit, git } from './run-env.mjs';
import fs from 'node:fs';
import { classifyPath, formatSkipLog } from '../sensitive-paths.mjs';
import { parseNameStatusZ } from '../audit/file-coverage.mjs';
import { log } from '../cli-io.mjs';
import { redactSecrets } from '../secret-patterns.mjs';
import { assertEgressSafe } from '../sensitive-egress-gate.mjs';

// dupHash (stable dedup/cluster hint — category|file|detail, consistent
// across S and DB findings so `merge` can pre-group VERBATIM duplicates; NOT
// semantic dedup) now imported from lib/solo-control/cluster-propose.mjs —
// this file's copy was byte-identical (flagged by `arch:duplicates`).

// ── target-commit discovery ──────────────────────────────────────────────────
// The discovery SQL, the identity partition and the external-findings read live in lib/solo-control/store-queries.mjs.
// `commit_sha` is HEAD at capture time (the PARENT of a dirty-tree audit); `(audited_sha, audited_tree)` is the real unit.

/** Find which local repo root contains `sha` (as a real commit). */
export function locateCommit(sha) {
  for (const root of REPO_ROOTS) {
    if (!fs.existsSync(root)) continue;
    if (tryGit(root, ['cat-file', '-e', `${sha}^{commit}`]) !== null) return root;
  }
  return null;
}

/** True when `tree` (a git tree object id) also resolves as a real tree object
 * in `root`'s object database — false for a tree captured on another machine/
 * clone or since garbage-collected.
 *
 * `audited_tree` has no durable retention mechanism (no ref pins it, since it
 * was written via a throwaway index — see `gitWorktreeTree`, `scripts/lib/
 * vcs.mjs`), so `git gc` could in principle prune it as an unreachable dangling
 * object before a solo-control replay reads it. Accepted risk, not eliminated:
 * this function is exactly the honest degrade for that case (a missing tree
 * becomes `unresolved-object-missing`, never a crash and never a silently wrong
 * diff) rather than a guarantee the object survives forever. */
export function treeExists(root, tree) {
  return tryGit(root, ['cat-file', '-e', `${tree}^{tree}`]) !== null;
}

/**
 * Rename AND copy detection, for the inventory and the content diff alike, so both see the same records.
 * `-C` alone only considers files the change modified, so a copy of an UNCHANGED `.env` read as a plain addition and was
 * sent; `--find-copies-harder` considers every file. `-l0` lifts the rename limit, past which git drops detection silently.
 * A copy edited below git's similarity threshold still reads as an addition: redaction and the egress gate cover that.
 */
const DETECT = ['-M', '-C', '--find-copies-harder', '-l0'];

/**
 * Shared tail of `extractDiff`/`extractAuditedDiff`: take the range's name-status inventory, drop every record with a
 * sensitive or generated-noise path on EITHER side, redact, egress-check. A rename judged by its new name alone would
 * send `.env`'s content out under an innocent filename. A move git reports as delete plus add is judged path by path;
 * redaction and the egress gate still apply to it.
 *
 * `nameStatus` is `git ... --name-status -z` output (NUL-separated: git's default quoting mangles non-ASCII names).
 * `rawDiffForFiles(pathspec)` is deferred so a sensitive-only range never runs the content command at all.
 */
export function finalizeDiff(nameStatus, rawDiffForFiles, label) {
  const files = [];
  const pathspec = new Set();
  const skipped = new Map(); // path -> category
  for (const { path: file, renamedFrom } of parseNameStatusZ(nameStatus)) { // throws on a truncated stream
    const sides = renamedFrom ? [renamedFrom, file] : [file];
    const category = sides.map((p) => classifyPath(p)).sort((x) => (x === 'sensitive' ? -1 : 1)).find(Boolean);
    if (category) {
      for (const p of sides) skipped.set(p, category);
      continue;
    }
    files.push(file);
    for (const p of sides) pathspec.add(p);
  }
  // A copy's source also has its own record; a path skipped by one record is never named by another.
  for (const p of skipped.keys()) pathspec.delete(p);
  const entries = [...skipped].map(([p, category]) => ({ path: p, category, pattern: category }));
  for (const line of formatSkipLog(entries, { logger: label })) log(line);
  const skippedSensitive = entries.map((e) => `${e.path} (${e.category})`);
  const clean = files.filter((f) => !skipped.has(f));
  if (clean.length === 0) return { diff: '', files: [], skippedSensitive };
  let diff = rawDiffForFiles([...pathspec]);
  diff = redactSecrets(diff).text; // {text, redacted} — take the redacted string
  assertEgressSafe(diff, { label });
  return { diff, files: clean, skippedSensitive };
}

/**
 * Extract the redacted, sensitive-file-filtered diff for a commit. Returns
 * { diff, files, skippedSensitive } or throws on an egress-gate refusal (a secret
 * in the diff — surface loudly, never send). `-U8` local context (NOT `-W` whole-
 * function, which inflates 2× on large commits without matching what the arms
 * audited — they map-reduce large diffs, they don't read whole function bodies).
 * NO truncation here: large diffs are CHUNKED at audit time (chunkDiff) so S gets
 * full coverage, mirroring the arms' map-reduce rather than seeing only a slice.
 *
 * For a REAL historical commit (`cmdApparatus`/`cmdApparatusBC`/`cmdJudgeGpt`/
 * `cmdPassRetro`'s manual `--commits`) — never called from the `discoverCommits`
 * auto-discovery path, which needs `extractAuditedDiff` below instead (a bare
 * `git show <sha>` is wrong when `sha` is HEAD at a dirty-tree audit's capture
 * time, not the commit containing the audited change).
 */
export function extractDiff(root, sha) {
  return extractRange(root, ['show', '--pretty=format:'], [sha], `solo-control:${sha.slice(0, 8)}`);
}

/** One range, two commands: the inventory and the content diff differ only in their output flags. */
function extractRange(root, verb, range, label) {
  const inventory = git(root, [...verb, '--name-status', '-z', ...DETECT, ...range]);
  return finalizeDiff(inventory, (paths) => git(root, ['--literal-pathspecs', ...verb, ...DETECT, ...range, '-U8', '--', ...paths]), label);
}

/**
 * Reconstruct the diff a `discoverCommits`-discovered audit unit actually
 * audited, from `{auditedSha, auditedTree}` (see `discoverCommits`'s docstring
 * for why `commit_sha`/a bare `git show` is wrong here). Self-evidencing
 * dirty/clean branch — no persisted flag needed:
 *
 *   - `auditedTree === git rev-parse <auditedSha>^{tree}` (worktree matched the
 *     committed tree) → the dirty-aware base rule put the diff base at
 *     `auditedSha~1`, i.e. the audited diff IS `git show <auditedSha>`.
 *   - Otherwise (worktree was dirty at capture) → the base WAS `auditedSha`, so
 *     the audited diff is `git diff <auditedSha> <auditedTree>`.
 *
 * Known, accepted limitation (see the plan's Risk register): an explicit
 * `--base` run (e.g. `/cycle`'s clustered `--cluster` resume) whose tree is
 * clean relative to its own HEAD is indistinguishable from the ordinary
 * clean-tree case and silently takes the `git show` branch, which is wrong for
 * that run — no column records the real base, so this is not detectable here.
 *
 * @returns {{diff:string, files:string[], skippedSensitive:string[]}}
 */
export function extractAuditedDiff(root, { auditedSha, auditedTree }) {
  const cleanTreeSha = git(root, ['rev-parse', `${auditedSha}^{tree}`]).trim();
  const label = `solo-control:${auditedSha.slice(0, 8)}`;
  if (cleanTreeSha === auditedTree) return extractRange(root, ['show', '--pretty=format:'], [auditedSha], label);
  return extractRange(root, ['diff'], [auditedSha, auditedTree], label);
}
