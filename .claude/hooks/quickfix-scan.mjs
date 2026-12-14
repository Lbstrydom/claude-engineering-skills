#!/usr/bin/env node
/**
 * @fileoverview PostToolUse hook — scans Edit/Write diffs for shortcut patterns.
 * Plan: docs/plans/brainstorm-quickfix-v1.md §B1, §11.D, §13.A, §15.A, §16.D.
 *
 * Reads PostToolUse JSON from stdin. Extracts file_path + new content.
 * Skips sensitive paths (.env, secrets/, .pem, etc.). Calls matchPatterns()
 * — already redacts before truncating. On hits, emits {systemMessage:"..."}
 * to stdout AND appends a redacted record to .audit/quickfix-hits.jsonl.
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

/**
 * Load the patterns module from whichever layout has it.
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
async function loadPatternsModule(candidates = LIB_CANDIDATES) {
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

  // Extract file_path + new content through the host oracle. If it cannot load,
  // the legacy Claude-shape parse runs instead (observable on stderr).
  const hostMod = await loadHookHost();
  let host = 'unknown';
  let toolName;
  let filePath;
  let diffText = '';

  if (hostMod) {
    host = hostMod.detectHookHost(payload);
    const ev = hostMod.normaliseToolEvent(payload);
    // Not a file edit/write (or Copilot with no Tier-2 mapping) — silently exit
    if (ev?.kind !== 'file') process.exit(0);
    toolName = ev.op === 'edit' ? 'Edit' : 'Write';
    filePath = ev.filePath;
    diffText = ev.text || '';
  } else {
    process.stderr.write('  [quickfix-hook] hook-host unavailable — legacy Claude path\n');
    toolName = payload?.tool_name || '';
    const toolInput = payload?.tool_input || {};
    filePath = toolInput.file_path || toolInput.filePath || '';
    if (toolName === 'Edit') {
      diffText = toolInput.new_string || '';
    } else if (toolName === 'Write') {
      diffText = toolInput.content || '';
    } else {
      // Not an Edit or Write — silently exit
      process.exit(0);
    }
  }

  if (!filePath || !diffText) {
    process.exit(0);
  }

  // Skip binary / lock-file extensions
  const ext = path.extname(filePath).toLowerCase();
  if (SKIP_EXTENSIONS.has(ext)) {
    process.exit(0);
  }

  // Audit Gemini-G2-H2: canonicalize the path BEFORE the sensitive-path
  // check. If the user runs claude from `secrets/` and edits
  // `api-keys.json`, the raw `filePath` is just `api-keys.json` (no
  // `secrets/` prefix). Without canonicalisation, isSensitivePath sees
  // the bare basename and lets the scan proceed.
  // Audit Gemini-G-M3: resolve relative paths against process.cwd()
  // (Claude Code's cwd at tool-invocation time), not REPO_ROOT.
  const absoluteFilePath = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
  const repoRelative = path.relative(REPO_ROOT, absoluteFilePath);

  // Lazy-load patterns module so the hook itself stays minimal.
  // Resolved across both tooling layouts — see LIB_CANDIDATES above.
  const patternsMod = await loadPatternsModule();
  if (!patternsMod) {
    process.stderr.write(
      `  [quickfix-hook] WARN: quickfix-patterns.mjs not found in either tooling layout `
      + `(looked in: ${LIB_CANDIDATES.join(', ')}) — skipping scan\n`,
    );
    process.exit(0);
  }
  const { matchPatterns, resolveAndClassify, loadSkippedPatternSet } = patternsMod;

  if (typeof resolveAndClassify !== 'function') {
    process.stderr.write('  [quickfix-hook] WARN: sensitive path resolver unavailable — skipping scan\n');
    process.exit(0);
  }
  // Resolve symlinks before scanning the payload or reading the file; unresolved paths fail closed.
  const verdict = resolveAndClassify(absoluteFilePath, { repoRoot: REPO_ROOT });
  if (verdict.category === 'sensitive') {
    process.exit(0);
  }

  // Phase 2 — adaptive-learning skip set.  Loaded once per hook invocation
  // (which IS once per Edit/Write — single fs.readFileSync, no network).
  // Empty Set when LEARNING_DISABLE=1, LEARNING_QUICKFIX=off, or cache absent.
  const skipPatterns = loadSkippedPatternSet({ cachePath: path.join(REPO_ROOT, '.audit', 'quickfix-pattern-stats.json') });

  // Best-effort full-file read for `nearby`-bearing patterns (code-audit
  // Gemini gate G1, round 2) — this is a PostToolUse hook, so the file is
  // already on disk with the edit applied. An Edit call's diffText is just
  // `new_string` (the isolated snippet), which usually lacks the 200 chars
  // of surrounding context `nearby` needs (e.g. a `.transaction(` wrapper
  // the edit itself didn't touch). Never fail the hook on a read error —
  // matchPatterns falls back to the diffText-only window when absent.
  let fullFileText;
  try { fullFileText = fs.readFileSync(verdict.canonical || absoluteFilePath, 'utf-8'); } catch { /* fall back silently */ }

  // Pass canonicalized repo-relative path into matchPatterns too — the
  // langGuard checks file extensions which work with either form, but
  // using the canonical form keeps the contract clean.
  const matches = matchPatterns(diffText, { filePath: repoRelative, skipPatterns, fullFileText });
  if (matches.length === 0) {
    process.exit(0);
  }

  // Compose system message — sorted by severity (high first)
  const sevOrder = { high: 0, medium: 1, low: 2 };
  matches.sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9));
  const lines = [`⚠ Quick-fix patterns matched in ${repoRelative}:`];
  for (const m of matches) {
    lines.push(`  • [${m.severity}] ${m.name}`);
    lines.push(`    Snippet: ${JSON.stringify(m.snippet)}`);
    lines.push(`    Suggest: ${m.suggestion}`);
  }
  lines.push(`(Disable for this line: append // quickfix-hook:ignore | session: QUICKFIX_HOOK_DISABLE=1)`);
  const systemMessage = lines.join('\n');

  // Telemetry — append redacted record to .audit/quickfix-hits.jsonl.
  // Phase 2: each match gets a stable `hit_id` (uuid) so the out-of-band
  // backfill-outcomes reconciler can dedupe + drain JSONL into the
  // `learning_decisions` cloud table without losing identity.
  // (matches already redacted by matchPatterns per §15.A — defence in depth via JSON serialisation)
  try {
    ensureDir(path.dirname(TELEMETRY_PATH));
    const ts = new Date().toISOString();
    const record = {
      ts,
      tool: toolName,
      file: repoRelative,
      matches: matches.map(m => ({
        name: m.name,
        severity: m.severity,
        snippet: m.snippet,
        hit_id: crypto.randomUUID(),
      })),
    };
    fs.appendFileSync(TELEMETRY_PATH, JSON.stringify(record) + '\n');
  } catch (err) {
    process.stderr.write(`  [quickfix-hook] WARN: telemetry write failed — ${err.code || err.message}\n`);
  }

  // Emit hook output — Claude Code reads this from stdout.
  // Audit R2-M7: process.exit(0) can terminate before piped stdio fully
  // flushes. Use the write-callback to ensure the byte stream completes
  // before we exit.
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
