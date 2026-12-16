#!/usr/bin/env node
/**
 * @fileoverview PreToolUse hook: refuses Edit / Write / NotebookEdit on a synced or generated copy
 * (`scripts/.claude-skills/**`, `.claude/skills/**`) and names the source to edit instead. The decision is
 * `scripts/lib/synced-copy-guard.mjs`; the written rule alone did not stop agents doing it.
 *
 * Fails OPEN and LOUD: whatever goes wrong, the edit proceeds with a message saying it was not checked. Only Node
 * built-ins load until a path is under a protected folder, so an ordinary edit can never be broken or made noisy.
 *
 * NOT covered: shell writes (`sed -i`, redirection, `Set-Content`), hosts that run no hooks, and Copilot's Edit
 * payload (only its Write is normalised).
 *
 * Disable: SYNCED_COPY_GUARD_DISABLE=1
 *
 * @module .claude/hooks/synced-copy-guard
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// This hook stays at `.claude/hooks/` in both layouts, so the tooling root is tried both ways.
const LIB_DIRS = Object.freeze([
  path.join(REPO_ROOT, 'scripts', 'lib'),
  path.join(REPO_ROOT, 'scripts', '.claude-skills', 'lib'),
]);
/** Mirrors the two prefixes the library judges; the test suite holds them together. */
const PROTECTED = /(^|\/)(scripts\/\.claude-skills|\.claude\/skills)\//i;

async function loadLib(name) {
  let failure = new Error(`${name} not found under scripts/lib or scripts/.claude-skills/lib`);
  for (const dir of LIB_DIRS) {
    const candidate = path.join(dir, name);
    if (!fs.existsSync(candidate)) continue;
    try {
      return await import(pathToFileURL(candidate).href);
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

/** The nearest existing ancestor, realpath-resolved, plus the missing suffix (a new file does not exist yet). */
function resolvedForm(absolute) {
  const missing = [];
  let current = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** Nearest ancestor holding `.git`; null only when there is confirmed to be none. */
function repoRootOf(absolute) {
  let dir = path.dirname(absolute);
  for (;;) {
    try {
      fs.statSync(path.join(dir, '.git'));
      return dir;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function emit(out) {
  // Write-callback: process.exit() can terminate before piped stdio flushes.
  process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(0));
}

function warn(host, message) {
  process.stderr.write(`  [synced-copy-guard] ${message}\n`);
  emit(host === 'copilot' ? { additionalContext: message } : { systemMessage: message });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8');
}

async function run(state) {
  const payload = JSON.parse(await readStdin());

  let hostMod = null;
  try {
    hostMod = await loadLib('hook-host.mjs');
  } catch {
    process.stderr.write('  [synced-copy-guard] hook-host unavailable — legacy Claude path\n');
  }
  let filePath;
  if (hostMod) {
    state.host = hostMod.detectHookHost(payload);
    const event = hostMod.normaliseToolEvent(payload);
    filePath = event?.kind === 'file' ? event.filePath : null;
  } else {
    filePath = payload?.tool_input?.file_path || payload?.tool_input?.notebook_path;
  }
  if (!filePath) return;

  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  const lexical = path.resolve(cwd, filePath);
  const candidates = [...new Set([lexical, resolvedForm(lexical)])]
    .filter((p) => PROTECTED.test(p.split(path.sep).join('/')));
  if (candidates.length === 0) return;

  const { decideSyncedCopyEdit } = await loadLib('synced-copy-guard.mjs');
  let warning = null;
  for (const candidate of candidates) {
    const repoRoot = repoRootOf(candidate);
    if (!repoRoot) continue;
    const relPath = path.relative(repoRoot, candidate).split(path.sep).join('/');
    const verdict = decideSyncedCopyEdit({ repoRoot, relPath });
    if (verdict.decision === 'deny') {
      emit(hostMod
        ? hostMod.formatHookOutput(state.host, 'PreToolUse', 'deny', verdict.reason)
        : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.reason } });
      return;
    }
    warning ??= verdict.warning;
  }
  if (warning) warn(state.host, warning);
}

async function main() {
  if (process.env.SYNCED_COPY_GUARD_DISABLE === '1') return;
  const state = { host: 'unknown' };
  try {
    await run(state);
  } catch (err) {
    // The error CODE or name only: a message can carry an absolute path or payload text.
    warn(state.host, `synced-copy guard failed (${err?.code ?? err?.name ?? 'error'}); this edit was NOT checked.`);
  }
}

await main();
