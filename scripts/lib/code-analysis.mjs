/**
 * Code analysis and chunking utilities for map-reduce audit architecture.
 * Extracted from shared.mjs — handles file chunking, dependency graphs, and audit units.
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizePath } from './file-io.mjs';
import { rangeTouchesHunks, strictChunkRanges } from './finding-scope.mjs';
import { getProfileForFile, getProfile } from './language-profiles.mjs';
import { wholeLinePrefix } from './hunk-window.mjs';

/**
 * Default profile for legacy callers that don't supply a profile argument.
 *
 * BACKWARD-COMPAT CONTRACT (Phase A): Before Phase A, these functions used
 * hardcoded JS regex patterns. Callers that omit `profile` now get identical
 * behavior via the JS profile, preserving the pre-Phase-A contract.
 *
 * For non-JS files, prefer to either:
 *   - Pass `profile` explicitly, OR
 *   - Call via `chunkLargeFile(src, filePath)` which auto-detects from filePath
 *
 * Known consequence: bare calls like `splitAtFunctionBoundaries(pySource)` with
 * no profile arg will use JS regex on Python source. This is the documented
 * fallback — callers are responsible for providing profile/filePath context
 * when analyzing non-JS code. See phase-a-language-aware-analysis.md §5.
 */
const DEFAULT_PROFILE = getProfile('js');

// ── Token Estimation ─────────────────────────────────────────────────────────

/** Estimate token count from character length (~4 chars per token). */
export function estimateTokens(text) {
  return Math.ceil((text || '').length / 4);
}

// ── Source Splitting ─────────────────────────────────────────────────────────

/**
 * Extract everything before the first function/class/const export.
 * Uses profile's getBoundaries capability. Returns first 2000 chars
 * for UNKNOWN profile or when no boundary found (safe degraded behavior).
 * @param {string} source - Source code
 * @param {object} [profile] - Language profile (falls back to JS for backward compat)
 * @returns {string} Import/header block
 */
export function extractImportBlock(source, profile = DEFAULT_PROFILE) {
  return extractImportHead(source, profile).text;
}

/** Characters the degraded (no-boundary) head may hold. */
const DEGRADED_HEAD_CHARS = 2000;

/**
 * The import/header block AND its line count: lines `[1, lines]` joined with '\n', no trailing newline. The degraded
 * head (no profile, or no boundary found) is the whole lines that fit in DEGRADED_HEAD_CHARS — never a character cut,
 * which left `.ai-organi` in a CSS head and read to the model as a broken selector
 * (docs/plans/audit-render-cut-markers.md D1). The count travels explicitly because `''` cannot tell 0 lines from one
 * empty line.
 * @param {string} source
 * @param {object} [profile]
 * @returns {{text: string, lines: number}}
 */
export function extractImportHead(source, profile = DEFAULT_PROFILE) {
  const effectiveProfile = profile || DEFAULT_PROFILE;
  const lines = source.split('\n');
  const boundaries = effectiveProfile.getBoundaries ? effectiveProfile.getBoundaries(lines) : [];
  const k = boundaries.length === 0 ? wholeLinePrefix(lines, DEGRADED_HEAD_CHARS) : boundaries[0];
  return { text: lines.slice(0, k).join('\n'), lines: k };
}

/**
 * Split source at function/class boundaries using profile's getBoundaries.
 * Returns [{source, startLine}] chunks. No branching on profile.id.
 * @param {string} source - Source code
 * @param {object} [profile] - Language profile (falls back to JS for backward compat)
 * @returns {Array<{source: string, startLine: number}>}
 */
export function splitAtFunctionBoundaries(source, profile = DEFAULT_PROFILE) {
  const effectiveProfile = profile || DEFAULT_PROFILE;
  const lines = source.split('\n');
  const boundaries = effectiveProfile.getBoundaries
    ? effectiveProfile.getBoundaries(lines)
    : [];

  if (boundaries.length === 0) {
    return [{ source, startLine: 1 }]; // Whole file as one chunk
  }

  const chunks = [];
  for (let i = 0; i < boundaries.length; i++) {
    const start = boundaries[i];
    const end = i + 1 < boundaries.length ? boundaries[i + 1] : lines.length;
    chunks.push({ source: lines.slice(start, end).join('\n'), startLine: start + 1 });
  }
  return chunks;
}

// ── File Chunking ────────────────────────────────────────────────────────────

/**
 * Optional listener told, per chunked file, how good the structural analysis was: `completed`,
 * `degraded` (the scanner bailed out, so a coarse whole-file line chunking was used) or
 * `unsupported` (no profile at all). The coverage ledger reads it so "no boundaries because the lexer gave up"
 * is never reported as "no boundaries". Module-global on purpose: one audit per process (CLI), the same accepted
 * pattern as the other module caches.
 * @type {((filePath: string, state: 'completed'|'degraded'|'unsupported') => void)|null}
 */
let _chunkingObserver = null;

/** @param {typeof _chunkingObserver} fn */
export function setChunkingObserver(fn) { _chunkingObserver = typeof fn === 'function' ? fn : null; }

function reportChunking(source, filePath, profile) {
  if (!_chunkingObserver) return;
  if (profile.id === 'unknown') { _chunkingObserver(filePath, 'unsupported'); return; }
  if (typeof profile.scanBoundaries === 'function') {
    _chunkingObserver(filePath, profile.scanBoundaries(source.split('\n')).state);
  }
}

/**
 * Chunk a large file by function boundaries, with import block prepended to each chunk.
 * Falls back to line-count splitting if no function boundaries found.
 * Profile is auto-detected from filePath when not provided.
 * @param {string} source - Source code
 * @param {string} filePath - File path (for profile detection + logging)
 * @param {number} [maxChunkTokens=6000] - Maximum tokens per chunk
 * @param {object} [profile] - Language profile (auto-detected from filePath if omitted)
 * @returns {Array<{imports: string, items: Array<{source: string, startLine: number}>, tokens: number}>}
 */
export function chunkLargeFile(source, filePath, maxChunkTokens = 6000, profile = null) {
  const resolvedProfile = profile || getProfileForFile(filePath);
  reportChunking(source, filePath, resolvedProfile);
  const { text: imports, lines: importLines } = extractImportHead(source, resolvedProfile);
  const functions = splitAtFunctionBoundaries(source, resolvedProfile);
  // `importLines` / `lineCount` let the renderer mark every elided span by real line number (renderChunkContext).
  const lineCount = source.split('\n').length;

  if (functions.length <= 1) {
    // No function boundaries found — line-count fallback
    const lines = source.split('\n');
    // At least one line per chunk: a tiny budget (`maxChunkTokens` < 20) floors to 0 and the loop below would never advance.
    const linesPerChunk = Math.max(1, Math.floor(maxChunkTokens * 4 / 80)); // ~80 chars per line avg
    const chunks = [];
    for (let i = 0; i < lines.length; i += linesPerChunk) {
      chunks.push({
        imports, importLines, lineCount,
        items: [{ source: lines.slice(i, i + linesPerChunk).join('\n'), startLine: i + 1 }],
        tokens: estimateTokens(imports) + estimateTokens(lines.slice(i, i + linesPerChunk).join('\n'))
      });
    }
    return chunks;
  }

  const chunks = [];
  let current = { imports, importLines, lineCount, items: [], tokens: estimateTokens(imports) };

  for (const fn of functions) {
    const fnTokens = estimateTokens(fn.source);
    if (current.tokens + fnTokens > maxChunkTokens && current.items.length > 0) {
      chunks.push(current);
      current = { imports, importLines, lineCount, items: [], tokens: estimateTokens(imports) };
    }
    current.items.push(fn);
    current.tokens += fnTokens;
  }
  if (current.items.length) chunks.push(current);
  return chunks;
}

// ── Export Extraction ────────────────────────────────────────────────────────

/**
 * Extract just the export signatures from a file (for peripheral files in oversized clusters).
 * Profile-dispatched export regex (Python uses def/class/ALL_CAPS; JS/TS uses `export`).
 * @param {string} filePath - File path to extract exports from
 * @returns {string} Export signatures as a comment block
 */
export function extractExportsOnly(filePath) {
  const profile = getProfileForFile(filePath);
  if (!profile.exportRegex) return `// ${filePath} — unsupported language`;
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) return '';
  const source = fs.readFileSync(absPath, 'utf-8');
  const lines = source.split('\n');
  const exports = lines.filter(l => profile.exportRegex.test(l));
  return `// ${filePath} — exports only\n${exports.join('\n')}`;
}

// ── Dependency Graph ─────────────────────────────────────────────────────────

/**
 * Build an import graph from file list, dispatching to each file's language profile.
 * @param {string[]} files - File paths to analyze
 * @param {object} [langContext] - Repo context for resolvers (Python package roots, etc.)
 * @returns {Map<string, Set<string>>} file -> Set of files it imports
 */
export function buildDependencyGraph(files, langContext = null) {
  const graph = new Map();
  const repoFileSet = langContext?.repoFileSet || new Set(files.map(normalizePath));

  for (const file of files) {
    const normFile = normalizePath(file);
    graph.set(normFile, new Set());
    const absPath = path.resolve(file);
    if (!fs.existsSync(absPath)) continue;

    const profile = getProfileForFile(file);
    if (!profile.importRegex || !profile.resolveImport) continue; // UNKNOWN / unsupported

    const content = fs.readFileSync(absPath, 'utf-8');
    // Clone the regex so .lastIndex state doesn't leak across files
    const regex = new RegExp(profile.importRegex.source, profile.importRegex.flags);
    let match;
    while ((match = regex.exec(content)) !== null) {
      const importRecord = profile.importExtractor(match);
      if (!importRecord) continue;
      const resolvedPaths = profile.resolveImport(importRecord, file, repoFileSet, langContext);
      for (const resolved of resolvedPaths) {
        graph.get(normFile).add(normalizePath(resolved));
      }
    }
  }
  return graph;
}

// ── Changed-chunk scoping (1c) ───────────────────────────────────────────────

/** Lines of slack either side of a hunk when deciding a chunk "overlaps the change" (the same slack as finding-scope's). */
export const CHUNK_SCOPE_WINDOW_LINES = 15;

/** `off` (default: every chunk, byte-identical), `overlap` (chunks the diff touches), `referenced` (those plus chunks defining a symbol they use). */
export function chunkScopeMode(env = process.env) {
  const v = String(env.AUDIT_CHUNK_SCOPE ?? '').trim().toLowerCase();
  return v === 'overlap' || v === 'referenced' ? v : 'off';
}

const DECLARED_NAME_RE = /(?:^|\n)\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|def|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
// A class/object METHOD definition (`  name(args) {`), which DECLARED_NAME_RE cannot see. Control keywords are excluded; a call site that
// looks like a method only RETAINS an extra chunk, which is the safe direction.
const METHOD_NAME_RE = /^[ \t]+(?:(?:static|async|get|set|public|private|protected|readonly|override|abstract)\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\([^)]*\)\s*(?::\s*[^{\n]+)?\{/gm;
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Selection counts the shared import block on the FIRST chunk only: an import edit is audited once, not by resending the whole file.
// (finding-scope's classification keeps the import range on every chunk, the fail-closed direction for the tag.)
const chunkRanges = (chunk, i) => strictChunkRanges(chunk, { withImports: i === 0 });

/**
 * Keep only the chunks of an oversized file that the change touches. Pure; returns `chunks` itself whenever scoping cannot be
 * decided honestly: mode off, no hunk evidence (`null`: not a changed file, or the map is unavailable), a chunk without a line
 * range, or nothing would be dropped / nothing would survive. FAIL CLOSED to "send everything": the cost of sending too much is
 * noise, of sending too little a missed defect.
 */
export function selectChangedChunks(chunks, filePath, scope) {
  const mode = scope?.mode ?? 'off';
  if (mode === 'off' || typeof scope?.hunksFor !== 'function' || chunks.length <= 1) return chunks;
  let hunks;
  try { hunks = scope.hunksFor(filePath); } catch { hunks = null; }
  if (!Array.isArray(hunks) || hunks.length === 0) return chunks;
  const ranges = chunks.map(chunkRanges);
  if (ranges.some((r) => r === null)) return chunks;
  const w = CHUNK_SCOPE_WINDOW_LINES;
  const touches = (rs) => rs.some(([s, e]) => rangeTouchesHunks(s, e, hunks, w));
  const keep = chunks.map((_, i) => touches(ranges[i]));
  if (mode === 'referenced') {
    const keptText = chunks.filter((_, i) => keep[i]).map((c) => c.items.map((it) => it.source).join('\n')).join('\n');
    chunks.forEach((c, i) => {
      if (keep[i]) return;
      const src = c.items.map((it) => it.source).join('\n');
      const names = [...src.matchAll(DECLARED_NAME_RE), ...src.matchAll(METHOD_NAME_RE)].map((m) => m[1]).filter((n) => !NOT_A_METHOD.has(n));
      for (const name of names) {
        if (new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`).test(keptText)) { keep[i] = true; break; }
      }
    });
  }
  const kept = chunks.filter((_, i) => keep[i]);
  if (kept.length === 0 || kept.length === chunks.length) return chunks;
  process.stderr.write(`  [map-reduce] ${filePath}: ${kept.length}/${chunks.length} chunks overlap the change (scope=${mode})\n`);
  return kept;
}

// ── Audit Units ──────────────────────────────────────────────────────────────

/**
 * Group files into audit units that fit within a context window.
 * Uses greedy bin-packing sorted by descending token count.
 * Files exceeding the budget are chunked by function boundaries.
 * @param {string[]} files - File paths to group
 * @param {number} [maxTokensPerUnit=30000] - Maximum tokens per audit unit
 * @param {number} [maxFilesPerUnit=Infinity] - Maximum files per audit unit (additive cap on top of token limit)
 * @param {{hunksFor?: ((p: string) => Array<{startLine: number, lineCount: number}>|null)|null, mode?: string}} [scope]
 *   Changed-chunk scoping (docs/plans/audit-out-of-diff-noise.md, item 1c). Absent or `mode: 'off'` the result is byte-identical.
 * @returns {Array<{files: string[], tokens: number, chunk?: object, strategy?: string}>}
 */
export function buildAuditUnits(files, maxTokensPerUnit = 30000, maxFilesPerUnit = Infinity, scope = null) {
  // Score and sort files
  const scored = files.map(f => {
    const absPath = path.resolve(f);
    const size = fs.existsSync(absPath) ? fs.statSync(absPath).size : 0;
    return { path: f, tokens: Math.ceil(size / 4), size };
  }).sort((a, b) => b.tokens - a.tokens);

  // Simple greedy bin-packing into units
  const units = [];
  let current = { files: [], tokens: 0 };

  for (const file of scored) {
    if ((current.tokens + file.tokens > maxTokensPerUnit || current.files.length >= maxFilesPerUnit) && current.files.length > 0) {
      units.push(current);
      current = { files: [], tokens: 0 };
    }

    // If single file exceeds budget, it needs chunking
    if (file.tokens > maxTokensPerUnit) {
      const absPath = path.resolve(file.path);
      if (fs.existsSync(absPath)) {
        const source = fs.readFileSync(absPath, 'utf-8');
        const allChunks = chunkLargeFile(source, file.path, Math.floor(maxTokensPerUnit * 0.8));
        const chunks = selectChangedChunks(allChunks, file.path, scope);
        for (const chunk of chunks) {
          units.push({ files: [file.path], tokens: chunk.tokens, chunk, strategy: 'chunked' });
        }
      }
      continue;
    }

    current.files.push(file.path);
    current.tokens += file.tokens;
  }
  if (current.files.length > 0) units.push(current);

  process.stderr.write(`  [map-reduce] ${files.length} files → ${units.length} audit units\n`);
  return units;
}

// ── Reduce Prompt ────────────────────────────────────────────────────────────

/**
 * System prompt for the REDUCE phase of map-reduce auditing.
 *
 * REDUCE answers with DECISIONS about payload refs (`ReduceDecisionSchema`,
 * reduce-decision-schema.mjs); code rebuilds each output finding from the full
 * MAP finding (upstream aa0298f2). Every field this prompt names must be a
 * property of the EMITTED schema — tests/reduce-rehydrate.test.mjs checks
 * `z.toJSONSchema(ReduceDecisionSchema)`, not the Zod source. The old prompt
 * told the model to "PRESERVE classification" from a payload that never
 * contained it; code preserves every MAP field now, so the prompt no longer asks.
 */
export const REDUCE_SYSTEM_PROMPT = `You are a SENIOR CODE REVIEWER synthesizing findings from multiple parallel audit passes.

Multiple reviewers have independently audited different parts of the same codebase. Each finding you are given
carries a \`ref\` (e.g. "F3") and \`_mapUnits\` (which reviewers found it). You do NOT rewrite findings: the
originals are kept exactly as written. You answer only with decisions about refs:

1. merge_groups — findings that describe the SAME issue (different wording, same problem). Name the clearest one
   as keep_ref and the rest as duplicate_refs. The group keeps the highest severity of its members automatically.
2. severity_elevations — a finding whose severity should be RAISED (e.g. it is one instance of a pattern several
   reviewers found). Give the ref and the raised severity. Never lower a severity.
3. systemic_findings — at most 5 NEW cross-unit findings: a class of issue that 3+ reviewers found in different
   files, or an issue that only shows across files (inconsistent error handling, missing auth in related routes).
   List every instance in source_refs (at least 2 distinct refs whose _mapUnits name 2+ different units) and
   write the category, section, detail, risk, recommendation and principle for the pattern as a whole, and set
   is_quick_fix if your recommendation is a band-aid. The instances stay in the output (never merge a ref you
   cite as a source); the systemic finding names what connects them.

Rules:
- Use only refs exactly as given. A ref may appear in at most one merge group. Leave a finding out of every list
  to keep it unchanged — that is the default and needs no decision.
- Do not invent findings no reviewer raised; a systemic finding must rest on its source_refs.
- An unknown ref, a lowered severity or a ref in two groups makes your whole answer unusable.`;

// ── Context Measurement ──────────────────────────────────────────────────────

/**
 * Measure total character count of files that would be sent in a context block.
 * @param {string[]} filePaths
 * @param {number} maxPerFile
 * @returns {number}
 */
export function measureContextChars(filePaths, maxPerFile = 10000) {
  let total = 0;
  for (const p of filePaths) {
    const abs = path.resolve(p);
    if (fs.existsSync(abs)) {
      const size = fs.statSync(abs).size;
      total += Math.min(size, maxPerFile);
    }
  }
  return total;
}
