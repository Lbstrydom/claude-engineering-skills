#!/usr/bin/env node
/**
 * @fileoverview PreToolUse hook: refuses Edit / Write / NotebookEdit, and the edit tools of VS Code's Copilot and Local chats, on a synced or generated copy
 * (`scripts/.claude-skills/**`, `.claude/skills/**`) and names the source to edit instead. The decision is
 * `scripts/lib/synced-copy-guard.mjs`; the written rule alone did not stop agents doing it.
 *
 * Fails OPEN and LOUD: whatever goes wrong, the edit proceeds with a message saying it was not checked. Only Node
 * built-ins load until a path is under a protected folder, so an ordinary edit can never be broken or made noisy.
 * The first look therefore reads every path field a host may use; which of them counts is still `hook-host.mjs`'s call.
 *
 * A NEW file in a synced skill folder passes on purpose: it is the consumer's own, and no sync overwrites it.
 *
 * NOT covered: shell writes (`sed -i`, redirection, `Set-Content`) and hosts that run no hooks.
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
/** The file headers of a patch, for the FIRST LOOK only; `hook-host.mjs` `editedPaths` decides which paths count. */
const PATCH_HEADER = /^\*\*\* [A-Z][A-Za-z ]*: (.+)$/gm;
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

/** Where a link points when `realpath` cannot follow it (its target does not exist yet); null for a non-link. */
function danglingTarget(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink() ? path.resolve(path.dirname(p), fs.readlinkSync(p)) : null;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** The nearest existing ancestor, realpath-resolved, plus the missing suffix (a new file does not exist yet). */
function resolvedForm(absolute) {
  const missing = [];
  let current = absolute;
  for (let hops = 0; ;) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const target = danglingTarget(current);
      // Giving up must not read as "unprotected": the throw becomes the unchecked warning.
      if (target && ++hops > 40) throw Object.assign(new Error('link chain too long'), { code: 'ELOOP' });
      if (target) {
        current = target;
        continue;
      }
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
  const input = payload?.tool_input ?? {};
  const cwd = typeof payload?.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  const protectedForms = (filePath) => {
    const lexical = path.resolve(cwd, filePath);
    return [...new Set([lexical, resolvedForm(lexical)])]
      .filter((p) => PROTECTED.test(p.split(path.sep).join('/')));
  };
  const patchText = [input, input.input].find((t) => typeof t === 'string') ?? '';
  const inPatch = [...patchText.matchAll(PATCH_HEADER)].map((m) => m[1].trim());
  const inBatch = Array.isArray(input.replacements) ? input.replacements.map((r) => r?.filePath) : [];
  const rawPaths = [input.file_path, input.filePath, input.notebook_path, input.path, ...inPatch, ...inBatch]
    .filter((p) => typeof p === 'string' && p);
  if (!rawPaths.some((p) => protectedForms(p).length > 0)) return;

  const hostMod = await loadLib('hook-host.mjs');
  state.host = hostMod.detectHookHost(payload);
  const candidates = [...new Set(hostMod.editedPaths(payload).flatMap(protectedForms))];
  if (candidates.length === 0) return;

  const { decideSyncedCopyEdit } = await loadLib('synced-copy-guard.mjs');
  let warning = null;
  for (const candidate of candidates) {
    const repoRoot = repoRootOf(candidate);
    if (!repoRoot) continue;
    const relPath = path.relative(repoRoot, candidate).split(path.sep).join('/');
    const verdict = decideSyncedCopyEdit({ repoRoot, relPath });
    if (verdict.decision === 'deny') {
      emit(hostMod.formatHookOutput(state.host, 'PreToolUse', 'deny', verdict.reason));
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
