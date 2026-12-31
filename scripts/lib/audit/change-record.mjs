/**
 * @fileoverview The VCS change record + policy exclusions the file-coverage ledger needs, built where `--scope diff` is
 * computed. Kept out of `openai-audit.mjs` (over the size limit; it may not grow) — this is the seam between "every file git
 * says changed" and "the files the audit will read".
 *
 * A file dropped as audit infrastructure (in a consumer that is every file the sync or installer delivered, committed or not), by `--exclude-paths` / `.auditignore`, or because its type is not one anyone audits
 * is still a CHANGED file. The ledger has to be able to say so, so the record is taken from the UNFILTERED set, and the two
 * refusal lists are returned alongside the filtered candidates.
 *
 * @module scripts/lib/audit/change-record
 */

import { execFileSync } from '../child-process.mjs';
import { isAuditInfraFile } from '../audit-scope.mjs';
import { parseDiffText } from '../diff-annotation.mjs';
import { countLinesOrNull, normalizePath } from '../file-io.mjs';
import { SYNC_BOOKKEEPING_FILES } from '../prepush-audit-gate.mjs';
import { createUpstreamOwnershipOracle } from '../upstream-ownership.mjs';
import { parseNameStatusZ } from './file-coverage.mjs';


/**
 * @param {object} input
 * @param {string[]} input.diffChanged `git diff --name-only <base>` output, split
 * @param {string[]} input.untrackedFiles `git ls-files --others --exclude-standard`, split
 * @param {string} input.baseSha the resolved, validated base
 * @param {boolean} input.allowInfraScope
 * @param {string[]} input.excludePatterns
 * @param {(files: string[], patterns: string[]) => string[]} input.applyExclusions
 * @param {string} [input.repoRoot]
 * @param {typeof execFileSync} [input.run] injectable for tests
 * @param {(p: string) => number|null} [input.countLines] injectable for tests (untracked files' line counts)
 * @returns {{changed: Array<{path: string, changeKind: string, renamedFrom: string|null, hunks?: object[]}>,
 *   excluded: {infra: string[], user: string[]}, candidates: string[], nameStatusError: string|null}}
 */
export function buildChangeRecord({ diffChanged, untrackedFiles, baseSha, allowInfraScope, excludePatterns, applyExclusions, repoRoot = process.cwd(), run = execFileSync, countLines = countLinesOrNull }) {
  const everyChanged = [...new Set([...diffChanged, ...untrackedFiles])];

  // Change KIND comes from git, never from filesystem presence. If the call fails (or its output is malformed) the SET is
  // unchanged but the kinds are UNKNOWN: they fall back to `modified` and the failure is returned + named on stderr, so a
  // deleted file mistaken for a modified one is a reported degradation, not a quiet one.
  let nameStatus = [];
  let nameStatusError = null;
  try {
    nameStatus = parseNameStatusZ(run('git', ['diff', '--name-status', '-z', baseSha], { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000 }));
  } catch (err) {
    nameStatusError = err?.message || String(err);
    process.stderr.write(`  [coverage] change kinds unavailable (${nameStatusError}) — tracked files are recorded as \`modified\`\n`);
  }
  const byPath = new Map(nameStatus.map((r) => [r.path, r]));
  const untracked = new Set(untrackedFiles);
  const hunksByPath = readChangeHunks({ baseSha, untrackedFiles, run, countLines });
  const changed = everyChanged.map((p) => {
    const rec = byPath.get(p) ?? { path: p, changeKind: untracked.has(p) ? 'untracked' : 'modified', renamedFrom: null };
    // `hunks` present = measured from the diff. Absent = unknown (diff unreadable, or no section for this path), which the
    // audit's hunk map treats as wholly changed, never as unchanged.
    // Only a path the parsed diff actually CONTAINS carries hunks. A path missing from it may be binary or mode-only —
    // or a section the parser did not recognise — so absence stays UNKNOWN (the hunk map then treats the file as
    // wholly changed), never a measured "no changed line" (code audit R2 H2/H3/H5). A null entry is unknown too.
    const measured = hunksByPath ? hunksByPath.get(normalizePath(p)) : null;
    const entry = Array.isArray(measured) ? { ...rec, hunks: measured } : rec;
    // Without name-status a rename's source is lost: depth selection must not trust such an entry.
    // The same holds for a tracked path name-status did not list (the tree moved between the two reads).
    return nameStatusError || (!byPath.has(p) && !untracked.has(p)) ? { ...entry, kindKnown: false } : entry;
  });

  // The bundle's own files are upstream's to audit. A fresh, uncommitted install put 151 migrations in one consumer's scope
  // (2026-12-31). Without a usable ownership record only the audit's own scripts
  // are dropped, by name, as before: a broken record is itself something to look at.
  const upstream = allowInfraScope ? null : createUpstreamOwnershipOracle(repoRoot, everyChanged);
  const isInfra = (f) => upstream !== null && (isAuditInfraFile(f) || upstream.isUpstreamOwned(f)
    || (upstream.sources.includes('sync-sidecar') && SYNC_BOOKKEEPING_FILES.includes(f)));
  const infra = everyChanged.filter(isInfra);
  let candidates = everyChanged.filter((f) => !isInfra(f));
  if (infra.length > 0) {
    process.stderr.write(`  [scope] ${infra.length} changed file(s) of the skills bundle left out: they are maintained upstream, so report a fault there `
      + '(--allow-infra-scope audits them)\n');
  }
  let user = [];
  if (excludePatterns.length > 0) {
    const kept = new Set(applyExclusions(candidates, excludePatterns));
    user = candidates.filter((f) => !kept.has(f));
    candidates = candidates.filter((f) => kept.has(f));
  }
  return { changed, excluded: { infra, user }, candidates, nameStatusError };
}

/**
 * The parsed `git diff -U0 <base>` (base vs WORKING TREE) — `parseDiffText`'s map, each entry carrying its `hunks` and its
 * post-image blob id (`postImage`), so a caller can verify the hunks still describe the file before trusting them
 * (`buildHunkMap`; docs/plans/final-review-hunk-windows.md). The ONE place these git flags live; `readChangeHunks` is
 * its hunks-only projection. Null when the diff cannot be read.
 *
 * @returns {Map<string, {hunks: object[], postImage?: string}>|null}
 */
export function readChangeDiff({ baseSha, run = execFileSync }) {
  try {
    const out = run('git', ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', baseSha], {
      encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 256 * 1024 * 1024,
    });
    return parseDiffText(String(out ?? ''));
  } catch (err) {
    process.stderr.write(`  [coverage] diff hunks unavailable (${err?.message || err}) — changed files are treated as wholly changed\n`);
    return null;
  }
}

/**
 * New-side diff hunks per changed path, so an R1 `--scope diff` round can centre its read windows on the change and
 * count the changed lines it did not read (docs/plans/audit-hunk-window-coverage.md D6). R2+ gets the same from the
 * operator's `--diff`; R1 had none, so every head-cut changed file in R1 was unmeasurable.
 *
 * `--no-textconv`: a configured textconv driver would otherwise number the TRANSFORMED text, not the bytes the readers
 * render. The prefixes are forced (`--src-prefix/--dst-prefix`) because a user's `diff.noprefix` would otherwise turn every
 * `+++ b/x` header into `+++ x`, which `parseDiffText` does not recognise — the map would come back empty and look
 * like "no changes". `maxBuffer` is raised for the same reason: a truncated diff must fail, not parse short.
 * An untracked file is wholly new: one hunk covering every line.
 *
 * @returns {Map<string, Array<{startLine: number, lineCount: number}>|null>|null} keyed by normalised path; a null
 *   entry = that file's change is unknown; a null map = the diff could not be read at all
 */
export function readChangeHunks({ baseSha, untrackedFiles = [], run = execFileSync, countLines = countLinesOrNull }) {
  const diffMap = readChangeDiff({ baseSha, run });
  if (!diffMap) return null;
  const map = new Map([...diffMap].map(([k, v]) => [k, v.hunks]));
  for (const p of untrackedFiles) {
    const lineCount = countLines(p);
    // An unreadable untracked file is UNKNOWN (null), never a measured empty change ([]).
    map.set(normalizePath(p), lineCount === null ? null : [{ startLine: 1, lineCount }]);
    if (lineCount === null) process.stderr.write(`  [coverage] ${p}: untracked file could not be read for its line count — its change is unknown\n`);
  }
  return map;
}
