#!/usr/bin/env node
/**
 * @fileoverview PostToolUse hook — parse-checks the `.mjs` files an edit wrote.
 *
 * Closes the edit→push feedback gap for the ONE defect class the regex
 * quick-fix scanner provably cannot see: a file that does not parse. Before
 * this hook the only deterministic check on a written `.mjs` was the pre-push
 * gate, so a syntax error survived from the moment it was written until push.
 *
 * Reads PostToolUse JSON from stdin. The file is already on disk with the
 * edit applied, so the check runs against the real bytes — not the diff
 * snippet — via `node --check <file>` in a subprocess.
 *
 * NEVER emits continue:false — nudge, not gate. Every uncertainty (spawn
 * failure, timeout, missing file, oversized output) fails OPEN and exits
 * silently. A parse error is never a false positive; anything else is not
 * reported at all.
 *
 * ## Scope contract — `.mjs` ONLY. Do not widen without a new decision.
 *
 * Measured 2026-08-20 on Node v22.23.2, not assumed:
 *   - `.js` containing JSX          → `node --check` exits 1. React consumers
 *                                     would get a false positive on every
 *                                     valid component. DISQUALIFYING.
 *   - `.ts` / `.tsx`                → exits 1 on valid type annotations.
 *   - `.js` with ESM syntax and no  → exits 0 (Node 22 module-syntax
 *     `"type":"module"`               detection), so module-type ambiguity is
 *                                     NOT the risk; JSX is.
 *   - `.mjs`                        → parses as ESM unconditionally; JSX in a
 *                                     `.mjs` could not be executed by node
 *                                     either, so a hit is always a true defect.
 *
 * This hook is a SYNTAX check. It is not a linter and must not grow into one:
 * the narrowness is what keeps it free of false positives and therefore worth
 * obeying. Adding a style/quality rule here is a new decision, not an
 * increment.
 *
 * Acceleration only, per the repo's standing rule that hooks are never cross-agent enforcement. One deadline covers
 * all files of an edit; those it does not reach are named as not checked.
 *
 * Disable: SYNTAX_CHECK_HOOK_DISABLE=1
 *
 * @module .claude/hooks/syntax-check
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HOOK_DIR, '..', '..');

// `.claude/hooks/` stays at its canonical path in BOTH layouts (see
// sync-path-map.mjs STAYS_AT_CANONICAL_PATH_PREFIXES), so this file cannot
// derive the tooling root from its own position — it must try both. In the
// source repo the library is `scripts/lib/`; in a consumer the synced tree is
// isolated under `scripts/.claude-skills/lib/`.
//
// This is not hypothetical. Measured 2026-08-20: the sibling hook
// `quickfix-scan.mjs` hardcodes `scripts/lib/`, so under a consumer layout it
// throws Cannot-find-module on every Edit/Write and exits 0 — silently inert
// for the whole life of the isolation layout. The sync content-rewriter only
// rewrites `node scripts/X.mjs` command strings, never a JS path expression.
const LIB_CANDIDATES = Object.freeze([
  path.join(REPO_ROOT, 'scripts', 'lib', 'sensitive-paths.mjs'),
  path.join(REPO_ROOT, 'scripts', '.claude-skills', 'lib', 'sensitive-paths.mjs'),
]);

/**
 * @returns {Promise<object|null>} the sensitive-paths module, or null if no
 *   layout resolved. Null means "cannot prove this file is safe to read", and
 *   the caller must then check NOTHING.
 */
async function loadSensitivePaths() {
  for (const candidate of LIB_CANDIDATES) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return await import(pathToFileURL(candidate).href);
    } catch { /* try the next layout */ }
  }
  return null;
}

// The host oracle (scripts/lib/hook-host.mjs), resolved across both layouts like the
// classifier above. Null means "run the legacy Claude-shape path" (observable on stderr).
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

/** Only this extension. See the scope contract above. */
const CHECKED_EXTENSION = '.mjs';
/** A parse error is a few lines; anything larger is pathological — fail open. */
const MAX_OUTPUT_BYTES = 256 * 1024;
/** Per `node --check` child. */
const TIMEOUT_MS = 5000;
/** All files together; the registered hook timeout is 10 s, and start-up and output need the rest. */
const DEADLINE_MS = 7500;
const MAX_NAMES = 10;
const NOT_CHECKED = '⚠ syntax-check: part of this edit could not be read, so it was NOT checked.';

// @duplicate-justification: target=.claude/hooks/bash-grep-nudge.mjs:readStdin reason=a hook runs as a standalone process under a host that may not have the repo's scripts tree; it must stay import-free and fail open, so the sibling hooks each keep their own copy
async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf-8');
}

/** Claude Code's own edit shape, for a tooling tree without the event reader. */
function legacyEdit(payload) {
  const toolName = payload?.tool_name;
  if (toolName !== 'Edit' && toolName !== 'Write') return null;
  const toolInput = payload.tool_input || {};
  const filePath = toolInput.file_path || toolInput.filePath;
  if (!filePath) return null;
  return { kind: 'edit', complete: true, changes: [{ kind: 'update', path: filePath, added: [] }] };
}

/** Relative paths are the event's cwd's in VS Code; Claude Code starts its hooks in the session's. */
function baseDir(payload, host) {
  const cwd = payload?.cwd;
  const usable = (host === 'copilot' || host === 'vscode-local')
    && typeof cwd === 'string' && path.isAbsolute(cwd) && fs.existsSync(cwd);
  return usable ? cwd : process.cwd();
}

const isChecked = (p) => path.extname(p).toLowerCase() === CHECKED_EXTENSION;

/** The tests may shorten the limits, never lengthen them. */
function lowered(limit) {
  const override = Number(process.env.SYNTAX_CHECK_TIMEOUT_MS);
  return override > 0 ? Math.min(limit, override) : limit;
}

/**
 * The files of an edit that are safe to read. `node --check` PRINTS THE OFFENDING SOURCE LINE, so a parse error in a
 * sensitive file would echo its contents into the transcript: the classifier re-checks the realpath and calls a
 * resolution error or a repo-escaping link sensitive. If it cannot be loaded or throws, NO file is read and the answer is
 * null, so the caller can say so: that fails open on the advisory and closed on safety.
 */
async function safeFiles(changes, { legacy }) {
  const sensitiveMod = await loadSensitivePaths();
  let classify = sensitiveMod?.classifyEditedFiles;
  // The legacy shape holds one file and no move, so judging it alone is enough for a tree this old.
  if (!classify && legacy && sensitiveMod?.resolveAndClassify) {
    classify = (list, opts) => list.map((c) => ({ ...sensitiveMod.resolveAndClassify(c.path, opts), path: c.path }));
  }
  if (!classify) return null;
  try {
    return classify(changes, { repoRoot: REPO_ROOT }).filter((f) => f.category !== 'sensitive' && isChecked(f.path));
  } catch {
    return null;
  }
}

/** The report for one file that does not parse. */
function failureBlock(targetPath, repoRelative, stderr, moved) {
  // A moved file's source can no longer be judged (it may have been a link to a sensitive file): print nothing from it.
  if (moved) {
    const line = /:(\d+)\r?$/m.exec(stderr)?.[1] ?? '?';
    return [`⚠ Syntax error — ${repoRelative}:${line} does not parse (\`node --check\`).`];
  }
  // Node prints the absolute path in its first line; rewrite it to repo-relative so the message does not carry the
  // checkout's ancestry. Keep the caret diagnostic and the SyntaxError line; drop node's internal stack frames and
  // version footer.
  const detail = stderr
    .split(targetPath).join(repoRelative)
    .split(/\r?\n/)
    .filter(line => !/^\s+at\s/.test(line) && !/^Node\.js v/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 800);
  return [`⚠ Syntax error — ${repoRelative} does not parse (\`node --check\`):`, detail];
}

/** `node --check` each file in turn, all of them under one deadline counted from the start of this process. */
function checkFiles(files) {
  const failures = [];
  const unchecked = [];
  const deadline = lowered(DEADLINE_MS);
  for (const file of files) {
    // Read from the canonical path the classifier cleared, not the raw input.
    const targetPath = file.canonical || file.path;
    if (!fs.existsSync(targetPath)) continue; // deleted or moved since the edit
    const repoRelative = path.relative(REPO_ROOT, targetPath) || path.basename(targetPath);
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) {
      unchecked.push(repoRelative);
      continue;
    }
    const res = spawnSync(process.execPath, ['--check', targetPath], {
      encoding: 'utf-8',
      timeout: Math.min(lowered(TIMEOUT_MS), remaining),
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    });
    const ran = !res.error && !res.signal;
    if (ran && res.status === 0) continue;
    const stderr = String(res.stderr || '');
    // Only a SyntaxError is a verdict. A timeout, signal, spawn failure, oversized output or unreadable file is not.
    if (ran && stderr.includes('SyntaxError')) failures.push(failureBlock(targetPath, repoRelative, stderr, file.moved));
    else unchecked.push(repoRelative);
  }
  return { failures, unchecked };
}

function composeMessage({ failures, unchecked }, complete) {
  const lines = failures.flat();
  if (failures.length > 0) lines.push('(Fix before continuing. Disable for this session: SYNTAX_CHECK_HOOK_DISABLE=1)');
  if (unchecked.length > 0) {
    const rest = unchecked.length - MAX_NAMES;
    lines.push(`⚠ syntax-check: did not finish; NOT checked: ${unchecked.slice(0, MAX_NAMES).join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`);
  }
  if (!complete) lines.push(NOT_CHECKED);
  return lines.join('\n');
}

async function main() {
  if (process.env.SYNTAX_CHECK_HOOK_DISABLE === '1') process.exit(0);

  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    // Malformed stdin — never fail the tool call.
    process.stderr.write('  [syntax-check] WARN: malformed stdin — skipping\n');
    process.exit(0);
  }

  // Read the edit through the host oracle (paths are all this hook needs). If it cannot load, or predates the reader,
  // the legacy Claude-shape parse runs instead.
  const loaded = await loadHookHost();
  const hostMod = typeof loaded?.readToolEvent === 'function' ? loaded : null;
  let host = 'unknown';
  let event;
  if (hostMod) {
    host = hostMod.detectHookHost(payload);
    event = hostMod.readToolEvent(payload);
  } else {
    process.stderr.write('  [syntax-check] hook-host unavailable — legacy Claude path\n');
    event = legacyEdit(payload);
  }
  if (event?.kind !== 'edit') process.exit(0);

  const base = baseDir(payload, host);
  const absolute = (p) => (path.isAbsolute(p) ? p : path.resolve(base, p));
  // Every change is classified, not only `.mjs` ones: a sensitive file may be renamed to one.
  const changes = event.changes.map((c) => ({ ...c, path: absolute(c.path), ...(c.from ? { from: absolute(c.from) } : {}) }));
  const touches = changes.some((c) => c.kind !== 'delete' && isChecked(c.path));
  const files = touches ? await safeFiles(changes, { legacy: !hostMod }) : [];
  const results = checkFiles(files ?? []);
  // Claude Code edits one file at a time and has always been silent when its check gives no verdict.
  const vsCode = host === 'copilot' || host === 'vscode-local';
  if (!vsCode) results.unchecked = [];

  const systemMessage = composeMessage(results, event.complete && !(vsCode && files === null));
  if (!systemMessage) process.exit(0);

  // Use the write-callback: process.exit(0) can terminate before piped stdio
  // flushes.
  const out = hostMod
    ? hostMod.formatHookOutput(host, 'PostToolUse', 'context', systemMessage)
    : { systemMessage };
  if (!out) process.exit(0);
  process.stdout.write(JSON.stringify(out) + '\n', () => process.exit(0));
}

main().catch(err => {
  // Last-resort: never fail the tool call because of a hook bug.
  process.stderr.write(`  [syntax-check] FATAL: ${err.message}\n`);
  process.exit(0);
});
