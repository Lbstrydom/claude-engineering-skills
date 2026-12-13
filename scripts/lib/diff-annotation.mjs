/**
 * @fileoverview Diff parsing and change-annotation for audit context.
 *
 * Parses unified diffs into per-file hunk maps, then annotates file content
 * with CHANGED/UNCHANGED markers so LLM auditors focus on new code.
 *
 * Split from file-io.mjs (Wave 2, Phase 2) for Single Responsibility.
 * @module scripts/lib/diff-annotation
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizePath } from './file-io.mjs';
import { fenceLanguageFor, commentPrefixFor, SOURCE_CODE_EXTENSIONS } from './file-taxonomy.mjs';
import { safeReadFile, isSensitiveFile } from './audit-scope.mjs';
import { redactSecrets } from './sensitive-egress-gate.mjs';
import {
  assembleBlocks, changedLineRanges, charsInRanges, formatRanges, gapMarkerFor, headCutBody, planHunkWindow, prefixRange, renderRanges,
} from './hunk-window.mjs';

// ── Diff Parsing ────────────────────────────────────────────────────────────

/**
 * Parse unified diff into line ranges per file.
 * @param {string} diffPath - Path to unified diff file
 * @returns {Map<string, {hunks: Array<{startLine: number, lineCount: number}>}>}
 */
export function parseDiffFile(diffPath) {
  const absPath = path.resolve(diffPath);
  if (!fs.existsSync(absPath)) {
    process.stderr.write(`  [diff] File not found: ${absPath}\n`);
    return new Map();
  }

  let content;
  try {
    content = decodeDiffBytes(fs.readFileSync(absPath));
  } catch (err) {
    process.stderr.write(`  [diff] Failed to read: ${err.message}\n`);
    return new Map();
  }

  return parseDiffContent(content, path.basename(absPath));
}

/**
 * {@link parseDiffText} with the operator's report: how much parsed, and a warning when a real patch parsed to nothing.
 * For a caller that already holds the patch text, so it parses the same snapshot it counted.
 */
export function parseDiffContent(content, label) {
  const diffMap = parseDiffText(content);
  const hunkCount = [...diffMap.values()].reduce((s, d) => s + d.hunks.length, 0);
  process.stderr.write(`  [diff] Parsed ${diffMap.size} files, ${hunkCount} hunks\n`);
  if (hunkCount === 0 && looksLikeUnifiedDiff(content)) {
    // A non-empty patch that yields nothing is a failed parse, not an empty
    // change set — say so, rather than letting R2+ silently lose its line focus.
    process.stderr.write(
      `  [diff] WARNING: ${label} contains unified-diff headers but parsed to 0 hunks — `
      + 'CHANGED/UNCHANGED annotations are OFF for this round. Regenerate it with '
      + '`git diff --output=<file> <base> -- .` (git writes the bytes itself; no shell re-encoding).\n',
    );
  }
  return diffMap;
}

/**
 * Decode a patch file's bytes whatever shell wrote it. PowerShell's `>`
 * re-encodes native output line by line: Windows PowerShell 5.1 writes
 * UTF-16LE with a BOM, 7.x writes UTF-8 with CRLF endings. Field report
 * 2026-09-26: every Windows R2 logged "Parsed 0 files, 0 hunks" against a
 * visibly non-empty patch. BOM/CRLF are folded in parseDiffText.
 * @param {Buffer} buf
 * @returns {string}
 */
export function decodeDiffBytes(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  }
  return buf.toString('utf-8');
}

function looksLikeUnifiedDiff(text) {
  return /^(?:diff --git |\+\+\+ |@@ )/m.test(String(text));
}

/**
 * Parse a unified-diff STRING into the same per-file hunk map as parseDiffFile,
 * without touching disk. Prefer this when the diff is already in memory (e.g.
 * `git diff` captured via execFileSync) — a file-backed parser forces a temp
 * file, and a predictable temp path is a symlink-race vector (audit R1-H4).
 * @param {string} content - unified diff text
 * @returns {Map<string, {hunks: Array<{startLine: number, lineCount: number}>}>}
 */
export function parseDiffText(content) {
  const diffMap = new Map();
  let currentFile = null;
  // Each file's POST-IMAGE blob id (its `index <pre>..<post>` line, abbreviated) is kept as `postImage`, so a supplied
  // diff can be checked against the working tree before its line numbers are trusted: the patch describes the current
  // file exactly when `git hash-object <file>` starts with it (docs/plans/audit-hunk-window-coverage.md D7 — a stale
  // diff otherwise misplaces every window, and the coverage count agrees with it).
  let pendingPostImage = null;
  // Strip a BOM and fold CRLF: `(.+)$` cannot match `+++ b/x\r` (`.` excludes
  // \r), so a CRLF patch dropped every file header — and every hunk with it,
  // since a hunk only attaches to a current file.
  const text = String(content).replace(/^﻿/, '').replace(/\r\n/g, '\n');
  for (const line of text.split('\n')) {
    // A new file section, or a deleted file's `+++ /dev/null`, ends the previous file: without this reset a
    // deleted file's `@@ -1,5 +0,0 @@` hunk was attributed to whichever file preceded it.
    if (line.startsWith('diff --git ') || line.startsWith('+++ /dev/null')) { currentFile = null; pendingPostImage = null; continue; }
    const indexMatch = currentFile === null ? line.match(/^index [0-9a-f]+\.\.([0-9a-f]+)/) : null;
    if (indexMatch) { pendingPostImage = indexMatch[1]; continue; }
    const fileMatch = line.match(/^\+\+\+ (?:b\/(.+)|("b\/.+"))$/);
    if (fileMatch) {
      currentFile = normalizePath(fileMatch[1] ?? unquoteGitPath(fileMatch[2]).slice(2));
      if (!diffMap.has(currentFile)) diffMap.set(currentFile, { hunks: [], postImage: pendingPostImage });
      pendingPostImage = null;
      continue;
    }
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch && currentFile) {
      diffMap.get(currentFile).hunks.push({
        startLine: Number.parseInt(hunkMatch[1], 10),
        lineCount: Number.parseInt(hunkMatch[2] || '1', 10),
      });
    }
  }
  return diffMap;
}

/**
 * Decode a C-quoted git path (`"b/caf\303\251.js"`). Git quotes a path holding non-ASCII bytes (under its default
 * `core.quotePath`) or special characters, escaping bytes as octal; an unquoted-only header parser silently dropped
 * every such file, which read downstream as "no changed line" (code audit R2, upstream 58f4e3a5).
 *
 * @param {string} quoted including the surrounding double quotes
 * @returns {string}
 */
export function unquoteGitPath(quoted) {
  const body = String(quoted).replace(/^"|"$/g, '');
  const simple = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { bytes.push(...Buffer.from(c, 'utf8')); continue; }
    const oct = body.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(oct)) { bytes.push(Number.parseInt(oct, 8)); i += 3; continue; }
    const next = body[i + 1];
    if (next === undefined) { bytes.push(92); continue; }
    bytes.push(next in simple ? simple[next] : next.charCodeAt(0));
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

// ── Annotation Styles ─────────────────────────────────────────────────────

// Block-style (`//`-marker) annotation applies to every taxonomy SOURCE language, plus the two stylesheet
// extensions it has always covered. Derived, so a new language is not silently a second-class citizen here.
const CODE_EXTS = new Set([...SOURCE_CODE_EXTENSIONS.map((e) => e.slice(1)), 'css', 'scss']);
// Annotation-style table (which COMMENT syntax is safe to inject), not a source-file predicate.
// XML-family files take header-only annotation: a `//` marker inside a .csproj is not valid XML.
const HEADER_ONLY_EXTS = new Set(['json', 'jsonc', 'json5', 'yaml', 'yml', 'md', 'markdown', 'html', 'htm', 'xml', 'txt', 'toml', 'ini',
  'csproj', 'vbproj', 'fsproj', 'props', 'targets', 'slnx', 'sln', 'config', 'resx', 'xaml']);

/**
 * Route a file to its annotation style based on extension.
 * @param {string} relPath
 * @returns {'block' | 'header-only'}
 */
export function getCommentStyle(relPath) {
  const ext = relPath.split('.').pop()?.toLowerCase() ?? '';
  // A markup-embedded language (vue, svelte, razor) has no safe line comment: header-only, never a `//` marker inside markup.
  if (commentPrefixFor(relPath) === null) return 'header-only';
  if (CODE_EXTS.has(ext)) return 'block';
  if (HEADER_ONLY_EXTS.has(ext)) return 'header-only';
  return 'block';
}

/**
 * Marker text injected around unchanged regions.
 *
 * **LINE comments, never `/* … *\/` block comments — load-bearing (2026-07-26).**
 * A hunk boundary lands wherever git put it, which is routinely *inside* a
 * file-level JSDoc block (git's 3 lines of leading context start mid-comment
 * whenever the first change is near the top of the file — the common case).
 * A marker containing `*\/` then CLOSES that JSDoc early and the file's real
 * `*\/` becomes a stray token, so the annotated payload handed to the auditor is
 * genuinely invalid JavaScript — `node --check` rejects it. That is not a
 * theoretical risk: it made a GPT pass emit a HIGH `[Sustainability] Syntax
 * error` against `tests/tiered-shadow-summary.test.mjs`, a file that parses
 * cleanly and runs 119 passing tests. The auditor was reading the corrupted
 * payload correctly; the annotator was lying to it.
 *
 * A `//` marker that lands inside a block comment is inert — it degrades to
 * plain comment text (the model still *sees* the words, it just carries no
 * delimiter force) instead of corrupting the parse. Degrading beats corrupting.
 * This also makes all four markers consistent: the CHANGED pair below has
 * always used line comments.
 *
 * Enforced by `tests/diff-annotation.test.mjs` — the invariant under test is
 * literally "no marker contains the two characters `*` `/` adjacent".
 */
const UNCHANGED_OPEN = '// ━━━━ UNCHANGED CONTEXT — DO NOT FLAG ━━━━';
const UNCHANGED_CLOSE = '// ━━━━ END UNCHANGED CONTEXT ━━━━';
const CHANGED_OPEN = '// ── CHANGED ──';
const CHANGED_CLOSE = '// ── END CHANGED ──';

/** Exported for the regression test that pins the no-`*\/` invariant. */
export const _annotationMarkers = {
  UNCHANGED_OPEN, UNCHANGED_CLOSE, CHANGED_OPEN, CHANGED_CLOSE,
};

/** A marker line in the file's own comment syntax: `//` markers are text, not comments, in Python, shell, Ruby, Lua… */
function _marker(marker, prefix) {
  return prefix === '//' ? marker : `${prefix}${marker.slice(2)}`;
}

function _annotateBlockStyle(raw, sortedHunks, prefix = '//') {
  const [UNCHANGED_OPEN_P, UNCHANGED_CLOSE_P, CHANGED_OPEN_P, CHANGED_CLOSE_P] = [UNCHANGED_OPEN, UNCHANGED_CLOSE, CHANGED_OPEN, CHANGED_CLOSE].map((m) => _marker(m, prefix));
  const lines = raw.split('\n');
  const annotated = [];
  let cursor = 0;

  for (const hunk of sortedHunks) {
    const hunkStart = Math.max(hunk.startLine - 1, 0);
    const hunkEnd = Math.min(hunkStart + hunk.lineCount, lines.length);

    if (cursor < hunkStart) {
      annotated.push(
        UNCHANGED_OPEN_P,
        ...lines.slice(cursor, hunkStart),
        UNCHANGED_CLOSE_P
      );
    }

    annotated.push(
      CHANGED_OPEN_P,
      ...lines.slice(hunkStart, hunkEnd),
      CHANGED_CLOSE_P
    );
    cursor = hunkEnd;
  }

  if (cursor < lines.length) {
    annotated.push(
      UNCHANGED_OPEN_P,
      ...lines.slice(cursor),
      UNCHANGED_CLOSE_P
    );
  }

  return { content: annotated.join('\n'), headerAnnotation: ' [CHANGED]' };
}

function _annotateHeaderOnlyStyle(raw, sortedHunks) {
  const numberedLines = raw.split('\n').map((line, i) => `${String(i + 1).padStart(4, ' ')} | ${line}`);
  const totalLines = numberedLines.length;
  const changedRanges = sortedHunks
    .map(h => `${h.startLine}-${Math.min(h.startLine + h.lineCount - 1, totalLines)}`)
    .join(', ');
  return {
    content: numberedLines.join('\n'),
    headerAnnotation: ` [CHANGED — LINES ${changedRanges} — REVIEW ONLY THESE LINES]`,
  };
}

// ── Annotated Context Assembly ────────────────────────────────────────────

/**
 * Read files with diff-based CHANGED/UNCHANGED markers.
 * @param {string[]} filePaths
 * @param {Map} diffMap - Output of parseDiffFile()
 * @param {object} opts
 * @param {number} [opts.maxPerFile=10000]
 * @param {number} [opts.maxTotal=120000]
 * @param {boolean} [opts.redact=true] - Redact secret-shaped content before
 *   annotation/truncation. Defaults to `true` (safe by default), mirroring
 *   `audit-scope.mjs::readFilesAsContext` — see
 *   docs/plans/discovery-portfolio-secret-redaction.md for why this is a
 *   separate implementation needing the identical fix, and why redaction
 *   runs BEFORE annotation (not after — annotation's hunk ranges are
 *   computed against the original file's line numbers; redaction is
 *   line-count-preserving, per `secret-patterns.mjs::redactSecrets`'s own
 *   doc comment, so it cannot desync them).
 * @returns {string}
 */
export function readFilesAsAnnotatedContext(filePaths, diffMap, opts = {}) {
  return readFilesAsAnnotatedContextDetailed(filePaths, diffMap, opts).context;
}

/**
 * The measured form of `readFilesAsAnnotatedContext`: the SAME render (one implementation, the string wrapper
 * above is byte-identical), plus a stats record in the shape `audit-scope.mjs::readFilesAsContextDetailed`
 * returns, so the coverage ledger can tell a complete render from one that head-cut the very code it was asked
 * about. `charsRendered` for a head-cut file is expressed in ORIGINAL-file characters (the annotated text is longer
 * than the file because of marker lines, so the raw cut point is scaled back): the ledger converts it to a line
 * count, and overstating it would understate the changed lines that went unread.
 *
 * @param {string[]} filePaths
 * @param {Map} diffMap
 * @param {object} [opts] same as readFilesAsAnnotatedContext
 * @returns {{context: string, stats: object}}
 */
export function readFilesAsAnnotatedContextDetailed(filePaths, diffMap, { maxPerFile = 10000, maxTotal = 120000, redact = true } = {}) {
  let total = '';
  let omitted = 0;
  const cwdBoundary = path.resolve('.');
  const stats = {
    requested: filePaths.length, maxPerFile, maxTotal,
    full: [], headTruncated: [], budgetOmitted: [], unreadable: [], sensitiveExcluded: [], redactionShortened: [],
    charsRendered: 0, charsOnDisk: 0,
  };

  const entries = [];
  for (const relPath of filePaths) {
    if (isSensitiveFile(relPath)) { stats.sensitiveExcluded.push(relPath); continue; }
    const built = _buildFileBlock(relPath, diffMap, cwdBoundary, maxPerFile, redact);
    if (built === null) { stats.unreadable.push(relPath); continue; }
    entries.push({ relPath, ...built });
  }

  // Breadth first (hunk-window.mjs): every base block under the old omit rule, then leftover budget grows windows.
  const { text, placement } = assembleBlocks(entries, maxTotal);
  total = text;
  entries.forEach((e, i) => {
    if (placement[i] === 'omitted') { omitted++; stats.budgetOmitted.push(e.relPath); return; }
    const meta = placement[i] === 'grown' ? e.grownMeta : e.baseMeta;
    stats.charsOnDisk += e.charsOnDisk;
    if (!meta.cut) { stats.full.push(e.relPath); return; }
    const rec = { path: e.relPath, charsOnDisk: e.charsOnDisk, charsRendered: meta.charsRendered };
    if (meta.ranges) Object.assign(rec, { ranges: meta.ranges, windowed: meta.windowed });
    stats.headTruncated.push(rec);
  });

  if (omitted > 0) total += `\n... [${omitted} file(s) omitted — context budget reached]\n`;
  stats.charsRendered = total.length;
  return { context: total, stats };
}

/**
 * One file's block(s) for the annotated reader.
 *
 * Within `maxPerFile` (measured on the ANNOTATED text, as always) the file renders whole. Over it, a file with hunks
 * renders a hunk-centred window of its ORIGINAL lines — each kept segment annotated on its own, so CHANGED markers
 * and line numbers stay true — plus a `grown` variant with every changed line (docs/plans/audit-hunk-window-coverage.md
 * D2-D3). An oversized file with no usable hunks is head-cut as before; its `charsRendered` is then scaled back to
 * original characters (the annotated text is longer than the file), and when no annotation was applied its exact
 * line range is reported too.
 *
 * @returns {{base: string, baseMeta: object, grown?: string|null, grownMeta?: object|null, charsOnDisk: number}|null}
 */
function _buildFileBlock(relPath, diffMap, cwdBoundary, maxPerFile, redact = true) {
  const result = safeReadFile(relPath, cwdBoundary);
  if (!result) return null;
  // Redact BEFORE annotating: redactSecrets preserves the original match's
  // newline count (secret-patterns.mjs), so hunk-range annotation below stays
  // correctly aligned to the file's real line numbers either way — but
  // redacting first also means no annotation marker text can ever land
  // between a secret's context and its value (the failure mode when this was
  // tried the other way around during plan review).
  const original = redact ? redactSecrets(result.content) : result.content;
  let raw = original;
  const lang = fenceLanguageFor(relPath);
  const charsOnDisk = result.content.length;
  const wrap = (header, body) => `### ${relPath}${header}\n\`\`\`${lang}\n${body}\n\`\`\`\n`;

  const diffInfo = diffMap?.get(normalizePath(relPath));
  let headerAnnotation = '';
  let sortedHunks = null;
  const blockStyle = getCommentStyle(relPath) === 'block';

  if (diffInfo && diffInfo.hunks.length > 0) {
    sortedHunks = [...diffInfo.hunks].sort((a, b) => a.startLine - b.startLine);
    const { content, headerAnnotation: ha } = blockStyle
      ? _annotateBlockStyle(raw, sortedHunks, commentPrefixFor(relPath))
      : _annotateHeaderOnlyStyle(raw, sortedHunks);
    raw = content;
    headerAnnotation = ha;
  }

  if (raw.length <= maxPerFile) return { base: wrap(headerAnnotation, raw), baseMeta: { cut: false }, charsOnDisk };

  const lines = original.split('\n');
  const changed = sortedHunks ? changedLineRanges(sortedHunks, lines.length) : [];
  if (changed.length === 0) {
    const { body, shown } = headCutBody(raw, maxPerFile);   // whole lines, never a mid-token cut (audit-render-cut-markers D1)
    return {
      base: wrap(headerAnnotation, body),
      baseMeta: {
        cut: true,
        // annotated text -> original-file characters (see readFilesAsAnnotatedContextDetailed)
        charsRendered: Math.floor(shown * (charsOnDisk / raw.length)),
        ranges: sortedHunks ? null : [prefixRange(original, shown)],
        windowed: false,
      },
      charsOnDisk,
    };
  }

  const prefix = commentPrefixFor(relPath);
  const gap = gapMarkerFor(blockStyle ? prefix : null);
  const segment = blockStyle
    ? (seg, first) => {
      const last = first + seg.length - 1;
      const sub = changed
        .filter(([s, e]) => e >= first && s <= last)
        .map(([s, e]) => ({ startLine: Math.max(s, first) - first + 1, lineCount: Math.min(e, last) - Math.max(s, first) + 1 }));
      return sub.length > 0 ? _annotateBlockStyle(seg.join('\n'), sub, prefix).content : seg.join('\n');
    }
    : (seg, first) => seg.map((line, i) => `${String(first + i).padStart(4, ' ')} | ${line}`).join('\n');
  // Charge the annotation's own text against the budget (code audit R2 M1): block style wraps each changed range in up
  // to four marker lines; header-only style prefixes every shown line with a `NNNN | ` gutter.
  const markerCost = [UNCHANGED_OPEN, UNCHANGED_CLOSE, CHANGED_OPEN, CHANGED_CLOSE].reduce((n, m) => n + m.length + 1, 0);
  const plan = planHunkWindow(lines, changed, blockStyle ? { maxPerFile, rangeOverhead: markerCost } : { maxPerFile, lineOverhead: 7 });
  const variant = (ranges) => ({
    block: wrap(`${headerAnnotation} [WINDOWED — shows lines ${formatRanges(ranges)} of ${lines.length}, centred on the diff]`, renderRanges(lines, ranges, gap, segment)),
    meta: { cut: true, charsRendered: charsInRanges(lines, ranges), ranges, windowed: true },
  });
  const base = variant(plan.base);
  const grown = plan.grown ? variant(plan.grown) : null;
  return { base: base.block, baseMeta: base.meta, grown: grown?.block ?? null, grownMeta: grown?.meta ?? null, charsOnDisk };
}
