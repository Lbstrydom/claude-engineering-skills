/**
 * @fileoverview The per-file admission gate and the verified read+parse behind it.
 *
 * Split out of `symbol-index/extract.mjs`.
 *
 * @module scripts/lib/symbol-index/file-admission
 */

import path from 'node:path';
import fs from 'node:fs';
import { isExtensionAllowlisted } from '../sensitive-egress-gate.mjs';
import { shouldSkipForIndexing, resolveAndClassify } from '../sensitive-paths.mjs';
import { readAdmittedSource } from './admitted-read.mjs';

// Files larger than this are skipped entirely. Found live: wine-cellar-app
// hung in ts-morph at 4.3GB heap, almost certainly parsing a generated /
// bundled file of multiple MB. Real source files (functions, components)
// rarely exceed 100KB; 500KB is a generous cap that preserves all real code.
export const MAX_FILE_BYTES = 500 * 1024;

/**
 * The single per-file admission decision: sensitive/generated-noise/drift-
 * exempt path skip, canonical (symlink-resolved) sensitivity + escape check,
 * extension allowlist, and the size cap — in that order, all before any
 * ts-morph read. Fail-closed with NO fallback to the pre-resolution path
 * (D4, resolves round-1 H6): a resolution failure, an escaped symlink, or a
 * canonical-sensitive target is refused outright, never re-tried against the
 * unresolved `abs` path.
 *
 * The extension gate runs on the CANONICAL path (`cls.canonical`), never the
 * raw `rel` — closing the symlink-bypass gap where a lexically-safe name
 * could point at a canonical target of a different (or no) extension. This
 * is the one behavior change from the pre-decomposition code (which checked
 * the extension on `rel`, before canonical resolution even ran).
 *
 * `classify` defaults to the real resolveAndClassify but is injectable —
 * mirrors the `beatFn` pattern Phase 1 established for runWithHeartbeat, so
 * a test can stub canonical-path resolution without a real filesystem
 * symlink fixture (round-2 M1).
 *
 * @param {string} abs - absolute path
 * @param {{repoRoot: string, classify?: typeof resolveAndClassify}} ctx
 * @returns {{admitted: boolean, rel: string, reason?: string, canonicalPath?: string, size?: number, cls?: object, lexicalSkip?: object, error?: Error}}
 */
export function admitFile(abs, { repoRoot, classify = resolveAndClassify }) {
  const rel = path.relative(repoRoot, abs).replace(/\\/g, '/');

  // Lexical skip covers categories `resolveAndClassify` does not: generatedNoise
  // and driftExempt (it only ever resolves/reports `sensitive`). In incremental
  // mode this is defence-in-depth (refresh.mjs already filtered the diff); in
  // full mode (no --files restriction) this IS the discovery filter — the same
  // skip policy applies to both modes (plan §6 WS3 R3-H3).
  const lexicalSkip = shouldSkipForIndexing(rel, ['sensitive', 'generatedNoise', 'driftExempt']);
  if (lexicalSkip.skip) {
    return { admitted: false, rel, reason: 'lexical-skip', lexicalSkip };
  }

  // WS-CANON (Gemini-G2 fix): canonical-path resolution happens ONCE per
  // file, BEFORE ts-morph reads the file into memory — resolve once, skip
  // the entire file if sensitive / escaped / unresolvable, AND feed ts-morph
  // the canonical path so we read exactly what the gate approved.
  const cls = classify(rel, { repoRoot });
  if (cls.resolutionFailed) {
    return { admitted: false, rel, reason: 'resolution-failed', cls };
  }
  if (cls.escapedRepo) {
    return { admitted: false, rel, reason: 'escaped-repo', cls };
  }
  if (cls.category === 'sensitive') {
    return { admitted: false, rel, reason: 'sensitive', cls };
  }

  // Only reachable with a real, safe, non-sensitive canonical path.
  const canonicalRel = path.relative(repoRoot, cls.canonical).replace(/\\/g, '/');
  if (!isExtensionAllowlisted(canonicalRel)) {
    return { admitted: false, rel, reason: 'extension-not-allowlisted', cls };
  }

  // Size cap — skip generated/bundled monsters before they OOM ts-morph.
  // Use the canonical path so a symlink to a huge real file is still caught.
  let size;
  try {
    size = fs.statSync(cls.canonical).size;
  } catch (err) {
    return { admitted: false, rel, reason: 'stat-error', cls, error: err };
  }
  if (size > MAX_FILE_BYTES) {
    return { admitted: false, rel, reason: 'size-cap', cls, size };
  }

  return { admitted: true, rel, canonicalPath: cls.canonical, cls, size };
}

/**
 * Load + parse one admitted file's SourceFile via ts-morph. The bytes come from
 * the SAME verified reader the Python stage uses (`readAdmittedSource`: open,
 * re-admit, dev+ino identity, bounded read) and ts-morph is handed the TEXT —
 * it never opens the path itself, so a swap after admission cannot reach it.
 *
 * @param {{canonicalPath: string, rel: string}} admission - from `admitFile`
 * @param {import('ts-morph').Project} project
 * @param {{repoRoot: string, readHooks?: object}} ctx - readHooks: test seams for the reader
 * @returns {{ok: true, sourceFile: import('ts-morph').SourceFile} | {ok: false, reason: 'parse-error'|'read-refused', error?: Error, detail?: string}}
 */
export function loadAndParseFile(admission, project, { repoRoot, readHooks }) {
  const read = readAdmittedSource(admission, {
    maxBytes: MAX_FILE_BYTES, readmit: () => admitFile(path.join(repoRoot, admission.rel), { repoRoot }), ...readHooks,
  });
  if (!read.ok) return { ok: false, reason: 'read-refused', detail: `${read.outcome}: ${read.detail}` };
  try {
    // utf8 decode + BOM strip, as ts-morph's own file read does; `overwrite`
    // because a re-run on the same Project must not throw on a known path.
    const text = read.bytes.toString('utf8').replace(/^\uFEFF/, '');
    return { ok: true, sourceFile: project.createSourceFile(admission.canonicalPath, text, { overwrite: true }) };
  } catch (err) {
    return { ok: false, reason: 'parse-error', error: err };
  }
}
