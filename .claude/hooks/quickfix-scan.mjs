#!/usr/bin/env node
/**
 * @fileoverview PostToolUse hook — scans Edit/Write diffs for shortcut patterns.
 * Plan: docs/plans/brainstorm-quickfix-v1.md §B1, §11.D, §13.A, §15.A, §16.D.
 *
 * Reads PostToolUse JSON from stdin and scans the text each edit added, one block of findings per file. Skips
 * sensitive paths (.env, secrets/, .pem, etc.). matchPatterns() redacts before truncating. On hits, emits one message
 * AND appends a redacted record per file to .audit/quickfix-hits.jsonl. An edit that could not be read completely is
 * reported as not checked.
 *
 * NEVER emits continue:false — nudge, not gate.
 *
 * Disable: QUICKFIX_HOOK_DISABLE=1 env or per-line `// quickfix-hook:ignore`.
 *
 * @module .claude/hooks/quickfix-scan
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve scripts/lib relative to this hook file (works regardless of cwd).
// Audit R1-M6: use fileURLToPath to handle Windows drive-letter and URL
// encoding correctly — manual `.pathname` slicing was brittle.
const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HOOK_DIR, '..', '..');

// ── Tooling-layout resolution ─────────────────────────────────────────────
//
// `.claude/hooks/` stays at its canonical path in BOTH layouts
// (sync-path-map.mjs STAYS_AT_CANONICAL_PATH_PREFIXES), so — unlike
// scripts/lib/db/schema-realization.mjs's `detectLayout` — this file's own
// path cannot tell us which layout it is installed under. The library it
// needs IS mapped: `scripts/lib/X` here, `scripts/.claude-skills/lib/X` in a
// consumer. The sync's content rewriter only rewrites `node scripts/<path>`
// command strings (sync-rewriter.mjs COMMAND_REGEX) and never touches a JS
// path expression, so the resolution has to happen here, at runtime.
//
// Hardcoding `scripts/lib/...` made this hook inert in EVERY consumer for the
// whole life of the isolation layout: the dynamic import threw, main().catch
// wrote a FATAL line to stderr, and the hook exited 0. Because it is
// nudge-not-gate, nothing ever surfaced. Confirmed 2026-08-20 against two real
// consumer checkouts; both stopped recording hits when the layout landed.
//
// A filesystem probe is the right instrument HERE, though it is the wrong one
// in schema-realization (where the two candidate migration directories belong
// to different databases, so "both exist" is ambiguous and dangerous). These
// two candidates name the SAME bundle-owned module, so if both ever existed
// either would be correct — the probe has no ambiguous answer to get wrong.
const LIB_CANDIDATES = Object.freeze([
  path.join(REPO_ROOT, 'scripts', 'lib', 'quickfix-patterns.mjs'),                   // source layout
  path.join(REPO_ROOT, 'scripts', '.claude-skills', 'lib', 'quickfix-patterns.mjs'), // consumer layout
]);

const SENSITIVE_CANDIDATES = Object.freeze([
  path.join(REPO_ROOT, 'scripts', 'lib', 'sensitive-paths.mjs'),
  path.join(REPO_ROOT, 'scripts', '.claude-skills', 'lib', 'sensitive-paths.mjs'),
]);

/**
 * Load a library module from whichever layout has it.
 *
 * Mirrors `loadSensitivePaths` in the sibling `syntax-check.mjs` — including
 * continuing past a candidate whose import THROWS, so a corrupt copy in one
 * layout cannot mask a good one in the other.
 *
 * @param {readonly string[]} [candidates]
 * @returns {Promise<object|null>} null when neither layout resolved, which
 *   means "this repo has no quickfix tooling installed" — a supported state
 *   (the sync copies the hook; a repo may carry it and not the library).
 */
async function loadFirst(candidates = LIB_CANDIDATES) {
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return await import(pathToFileURL(candidate).href);
    } catch { /* try the next layout */ }
  }
  return null;
}

// The host oracle (scripts/lib/hook-host.mjs), resolved across both layouts from this
// file's own directory. Null means "run the legacy Claude-shape path".
const HOST_LIB_CANDIDATES = Object.freeze([
  path.join(REPO_ROOT, 'scripts', 'lib', 'hook-host.mjs'),
  path.join(REPO_ROOT, 'scripts', '.claude-skills', 'lib', 'hook-host.mjs'),
]);

// @duplicate-justification: target=.claude/hooks/bash-grep-nudge.mjs:loadHookHost reason=a hook runs as a standalone process under a host that may not have the repo's scripts tree; it must stay import-free and fail open, so the sibling hooks each keep their own copy
async function loadHookHost() {
  for (const candidate of HOST_LIB_CANDIDATES) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return await import(pathToFileURL(candidate).href);
    } catch { /* try the next layout */ }
  }
  return null;
}

const MAX_FILE_BLOCKS = 10;
const NOT_CHECKED = '⚠ quickfix-scan: part of this edit could not be read, so it was NOT checked.';

// Overridable so the hook's OWN integration tests (which spawn this file as a
// subprocess against the real repo root) write to a throwaway path instead of
// the live telemetry log. Without this the suite appends a hit per test run per
// fixture: 4,386 of the first 4,548 recorded hits (96%) were three fixture
// paths, which would have resolved to fabricated `accept/file-deleted`
// outcomes and poisoned the quickfix pattern posteriors.
const TELEMETRY_PATH = process.env.QUICKFIX_TELEMETRY_PATH
  || path.join(REPO_ROOT, '.audit', 'quickfix-hits.jsonl');
const SKIP_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg', '.pdf', '.zip', '.tar', '.gz', '.lock', '.bin']);

// @duplicate-justification: target=.claude/hooks/bash-grep-nudge.mjs:readStdin reason=a hook runs as a standalone process under a host that may not have the repo's scripts tree; it must stay import-free and fail open, so the sibling hooks each keep their own copy
async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf-8');
}

// @duplicate-justification: target=scripts/lib/cli-io.mjs:ensureDir reason=a hook runs as a standalone process under a host that may not have the repo's scripts tree; it must stay import-free and fail open, so the sibling hooks each keep their own copy
function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
}

/** Claude Code's own edit shape, for a tooling tree without the event reader. */
function legacyEdit(payload) {
  const toolName = payload?.tool_name;
  if (toolName !== 'Edit' && toolName !== 'Write') return null;
  const input = payload.tool_input || {};
  const filePath = input.file_path || input.filePath;
  if (!filePath) return null;
  const text = (toolName === 'Edit' ? input.new_string : input.content) || '';
  const kind = toolName === 'Edit' ? 'update' : 'add';
  return { kind: 'edit', complete: true, changes: [{ kind, path: filePath, added: text ? [text] : [] }] };
}

/** Relative paths are the event's cwd's in VS Code; Claude Code starts its hooks in the session's. */
function baseDir(payload, host) {
  const cwd = payload?.cwd;
  const usable = (host === 'copilot' || host === 'vscode-local')
    && typeof cwd === 'string' && path.isAbsolute(cwd) && fs.existsSync(cwd);
  return usable ? cwd : process.cwd();
}

const isScannable = (change) => change.kind !== 'delete' && change.added.length > 0
  && !SKIP_EXTENSIONS.has(path.extname(change.path).toLowerCase());

/** The matches of one file's added runs, and the kind of the change that brought the first. */
function scanFile(file, { matchPatterns, skipPatterns, dedupe }) {
  const repoRelative = path.relative(REPO_ROOT, file.path);
  // Best-effort full-file read for `nearby`-bearing patterns: the file is already on disk with the edit applied, and an
  // added run usually lacks the surrounding context (a `.transaction(` wrapper the edit did not touch). Only searched,
  // never printed.
  let fullFileText;
  try { fullFileText = fs.readFileSync(file.canonical || file.path, 'utf-8'); } catch { /* match on the run alone */ }

  const matches = [];
  const seen = new Set();
  let kind;
  for (const change of file.changes.filter(isScannable)) {
    for (const run of change.added) {
      for (const match of matchPatterns(run, { filePath: repoRelative, skipPatterns, fullFileText })) {
        const key = JSON.stringify([match.name, match.snippet]);
        if (dedupe && seen.has(key)) continue;
        seen.add(key);
        matches.push(match);
        kind ??= change.kind;
      }
    }
  }
  const sevOrder = { high: 0, medium: 1, low: 2 };
  matches.sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9));
  return { file: repoRelative, tool: kind === 'add' ? 'Write' : 'Edit', matches };
}

/**
 * Resolve symlinks before scanning a payload or reading a file; unresolved paths fail closed.
 *
 * @returns {Promise<object[]|null>} null when a library is missing or broken, so nothing was scanned
 */
async function scanEdit(changes, { legacy, dedupe }) {
  // Lazy-load so the hook itself stays minimal. Resolved across both tooling layouts — see LIB_CANDIDATES above.
  const patternsMod = await loadFirst();
  if (!patternsMod) {
    process.stderr.write(
      `  [quickfix-hook] WARN: quickfix-patterns.mjs not found in either tooling layout `
      + `(looked in: ${LIB_CANDIDATES.join(', ')}) — skipping scan\n`,
    );
    return null;
  }
  const { matchPatterns, resolveAndClassify, loadSkippedPatternSet } = patternsMod;
  const sensitiveMod = await loadFirst(SENSITIVE_CANDIDATES);
  let classify = sensitiveMod?.classifyEditedFiles;
  // The legacy shape holds one file and no move, so judging it alone is enough for a tree this old.
  if (!classify && legacy && typeof resolveAndClassify === 'function') {
    classify = (list, opts) => list.map((c) => ({ ...resolveAndClassify(c.path, opts), path: c.path, changes: [c] }));
  }
  let verdicts;
  try { verdicts = classify?.(changes, { repoRoot: REPO_ROOT }); } catch { /* reported below */ }
  if (!verdicts) {
    process.stderr.write('  [quickfix-hook] WARN: sensitive path resolver unavailable — skipping scan\n');
    return null;
  }
  const files = verdicts.filter((f) => f.category !== 'sensitive' && f.changes.some(isScannable));

  // Adaptive-learning skip set, loaded once per invocation (a single read, no network). Empty when
  // LEARNING_DISABLE=1, LEARNING_QUICKFIX=off, or the cache is absent.
  const skipPatterns = loadSkippedPatternSet({ cachePath: path.join(REPO_ROOT, '.audit', 'quickfix-pattern-stats.json') });
  return files.map((f) => scanFile(f, { matchPatterns, skipPatterns, dedupe })).filter((r) => r.matches.length > 0);
}

/**
 * Append one redacted record per file. Each match gets a stable `hit_id` so the out-of-band backfill-outcomes reconciler
 * can dedupe and drain the JSONL into `learning_decisions` without losing identity. Snippets are already redacted by
 * matchPatterns.
 */
function recordHits(results) {
  try {
    ensureDir(path.dirname(TELEMETRY_PATH));
    const ts = new Date().toISOString();
    for (const r of results) {
      const record = {
        ts,
        tool: r.tool,
        file: r.file,
        matches: r.matches.map(m => ({ name: m.name, severity: m.severity, snippet: m.snippet, hit_id: crypto.randomUUID() })),
      };
      fs.appendFileSync(TELEMETRY_PATH, JSON.stringify(record) + '\n');
    }
  } catch (err) {
    process.stderr.write(`  [quickfix-hook] WARN: telemetry write failed — ${err.code || err.message}\n`);
  }
}

/** One block per file, at most `MAX_FILE_BLOCKS`, then a count of the rest. */
function composeMessage(results, complete) {
  const lines = [];
  for (const r of results.slice(0, MAX_FILE_BLOCKS)) {
    lines.push(`⚠ Quick-fix patterns matched in ${r.file}:`);
    for (const m of r.matches) {
      lines.push(`  • [${m.severity}] ${m.name}`);
      lines.push(`    Snippet: ${JSON.stringify(m.snippet)}`);
      lines.push(`    Suggest: ${m.suggestion}`);
    }
  }
  if (results.length > MAX_FILE_BLOCKS) lines.push(`(+${results.length - MAX_FILE_BLOCKS} more file(s) with matches)`);
  if (results.length > 0) lines.push(`(Disable for this line: append // quickfix-hook:ignore | session: QUICKFIX_HOOK_DISABLE=1)`);
  if (!complete) lines.push(NOT_CHECKED);
  return lines.join('\n');
}

async function main() {
  // Disable env — exit silently
  if (process.env.QUICKFIX_HOOK_DISABLE === '1') {
    process.exit(0);
  }

  let payload;
  try {
    const raw = await readStdin();
    payload = JSON.parse(raw);
  } catch {
    // Malformed stdin — log + exit. Don't fail the tool call.
    process.stderr.write('  [quickfix-hook] WARN: malformed stdin — skipping scan\n');
    process.exit(0);
  }

  // Read the edit through the host oracle. If it cannot load, or predates the reader, the legacy Claude-shape parse
  // runs instead (observable on stderr).
  const loaded = await loadHookHost();
  const hostMod = typeof loaded?.readToolEvent === 'function' ? loaded : null;
  let host = 'unknown';
  let event;
  if (hostMod) {
    host = hostMod.detectHookHost(payload);
    event = hostMod.readToolEvent(payload);
  } else {
    process.stderr.write('  [quickfix-hook] hook-host unavailable — legacy Claude path\n');
    event = legacyEdit(payload);
  }
  if (event?.kind !== 'edit') process.exit(0);

  const base = baseDir(payload, host);
  const absolute = (p) => (path.isAbsolute(p) ? p : path.resolve(base, p));
  const changes = event.changes.map((c) => ({ ...c, path: absolute(c.path), ...(c.from ? { from: absolute(c.from) } : {}) }));
  const vsCode = host === 'copilot' || host === 'vscode-local';
  const scanned = changes.some(isScannable) ? await scanEdit(changes, { legacy: !hostMod, dedupe: vsCode }) : [];
  const results = scanned ?? [];
  if (results.length > 0) recordHits(results);

  // Claude Code has always been silent when a library is missing.
  const systemMessage = composeMessage(results, event.complete && !(vsCode && scanned === null));
  if (!systemMessage) process.exit(0);

  // Use the write-callback: process.exit(0) can terminate before piped stdio fully flushes.
  const out = hostMod
    ? hostMod.formatHookOutput(host, 'PostToolUse', 'context', systemMessage)
    : { systemMessage };
  if (!out) process.exit(0);
  process.stdout.write(JSON.stringify(out) + '\n', () => process.exit(0));
}

main().catch(err => {
  // Last-resort: never fail the tool call due to a hook bug
  process.stderr.write(`  [quickfix-hook] FATAL: ${err.message}\n`);
  process.exit(0);
});
