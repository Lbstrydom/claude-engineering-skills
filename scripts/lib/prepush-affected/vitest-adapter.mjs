/**
 * @fileoverview The vitest adapter: the argv for selecting, running and reporting, and the parsers for vitest's own
 * machine output. The affected set is vitest's answer from its own module graph (`list --changed`), never one this
 * repo re-derives. Every parser is strict: anything unexpected is `{ok: false}`, which the caller turns into the full
 * suite. Plan: docs/plans/prepush-affected-tests.md.
 *
 * @module scripts/lib/prepush-affected/vitest-adapter
 */
import path from 'node:path';

/** vitest's own entry, run with `node` directly: no npx, no shell, Windows-safe argv. */
export const vitestEntry = (repoRoot) => path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');

/** `vitest list` over what changed since `base`, files only, written to `jsonPath`. */
export function listArgs({ base, vitestArgs, filters, jsonPath }) {
  return ['list', '--changed', base, '--filesOnly', `--json=${jsonPath}`, ...vitestArgs, ...filters];
}

/** A run of `targets` (the selection, or the declared filters for a full run) with a json report beside the console one. */
export function runArgs({ vitestArgs, targets, reportPath }) {
  return ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${reportPath}`, ...vitestArgs, ...targets];
}

/** Longest file list (characters) one vitest run takes: Windows caps a whole command line at 32,767. */
export const MAX_BATCH_CHARS = 20000;

/** Files per batch under a declared budget: an expiry then loses at most one small batch, not the whole selection. */
export const BUDGET_BATCH_FILES = 100;

/**
 * Split a selection into runs that each fit one command line (and, under a budget, at most `maxFiles` files). Order kept;
 * a single over-long path still gets its own batch.
 */
export function chunkFiles(files, maxChars = MAX_BATCH_CHARS, maxFiles = Infinity) {
  const batches = [];
  let cur = [];
  let len = 0;
  for (const f of files) {
    if (cur.length && (len + f.length + 1 > maxChars || cur.length >= maxFiles)) { batches.push(cur); cur = []; len = 0; }
    cur.push(f);
    len += f.length + 1;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/** Absolute or repo-relative → repo-relative forward-slashed, or null when it escapes the repo. */
export function toRepoRelative(file, repoRoot) {
  if (typeof file !== 'string' || file === '') return null;
  const rel = path.relative(repoRoot, path.resolve(repoRoot, file));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/**
 * `vitest list --filesOnly --json` → the selected test files, repo-relative and deduplicated.
 * @param {string|null} text
 * @param {string} repoRoot
 * @returns {{ok: true, files: string[]} | {ok: false, reason: string}}
 */
export function parseListJson(text, repoRoot) {
  if (typeof text !== 'string') return { ok: false, reason: 'the list file was not written' };
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, reason: `the list is not JSON (${e.message})` }; }
  if (!Array.isArray(raw)) return { ok: false, reason: 'the list is not an array' };
  const files = new Set();
  for (const item of raw) {
    const rel = toRepoRelative(item?.file, repoRoot);
    if (!rel) return { ok: false, reason: `a listed entry has no file inside the repo (${JSON.stringify(item?.file ?? item)})` };
    files.add(rel);
  }
  return { ok: true, files: [...files].sort() };
}

/**
 * vitest's json reporter → what executed. Jest-compatible shape: `numTotalTests`, `numPassedTests`,
 * `testResults[].name` (absolute file).
 * @returns {{ok: true, total: number, passed: number, files: string[]} | {ok: false, reason: string}}
 */
export function parseRunReport(text, repoRoot) {
  if (typeof text !== 'string') return { ok: false, reason: 'the json report was not written' };
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, reason: `the json report is not JSON (${e.message})` }; }
  const { numTotalTests: total, numPassedTests: passed, testResults } = raw ?? {};
  if (!Number.isInteger(total) || !Number.isInteger(passed) || !Array.isArray(testResults)) {
    return { ok: false, reason: 'the json report lacks numTotalTests/numPassedTests/testResults' };
  }
  const files = new Set();
  for (const r of testResults) {
    const rel = toRepoRelative(r?.name, repoRoot);
    if (!rel) return { ok: false, reason: `a reported test file is outside the repo (${JSON.stringify(r?.name)})` };
    files.add(rel);
  }
  return { ok: true, total, passed, files: [...files].sort() };
}
