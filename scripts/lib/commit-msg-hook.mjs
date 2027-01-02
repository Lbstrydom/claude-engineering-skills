/**
 * @fileoverview The managed consumer `commit-msg` hook: install, report, and "is it on here?"
 * (docs/plans/strip-ai-coauthor-lines.md). The hook itself is the switch: where no `commit-msg` hook names the
 * strip script, nothing strips. A hook this module did not write is reported, never overwritten.
 *
 * @module scripts/lib/commit-msg-hook
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from './child-process.mjs';
import { sanitizeGitEnv } from './git-env-sanitize.mjs';
import { stripAiCoAuthors } from './ai-coauthor.mjs';

export const COMMIT_MSG_MARKER = '# managed-by: claude-engineering-skills commit-msg (AI co-author lines)';
const STRIP_SCRIPT = 'commit-msg-strip.mjs';
// Git's own worktree list names the main checkout first, from any linked worktree.
const MAIN_CHECKOUT = "$(git worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')";
const CHAIN_LINE = `node "${MAIN_CHECKOUT}/scripts/.claude-skills/${STRIP_SCRIPT}" "$1" || true`;

// A linked worktree has no gitignored tooling of its own: fall back to the main checkout's copy.
export const COMMIT_MSG_HOOK = `#!/bin/sh
${COMMIT_MSG_MARKER}
# Never blocks a commit: no node or no script means the message is left as it was.
rel="scripts/.claude-skills/${STRIP_SCRIPT}"
script="$(git rev-parse --show-toplevel 2>/dev/null)/$rel"
if [ ! -f "$script" ]; then
  script="${MAIN_CHECKOUT}/$rel"
fi
if [ -f "$script" ] && command -v node >/dev/null 2>&1; then
  node "$script" "$1" || true
fi
exit 0
`;

function gitPaths(repoPath) {
  const env = sanitizeGitEnv(repoPath);
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir', '--git-path', 'hooks/commit-msg'], {
      cwd: repoPath, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split(/\r?\n/);
    const [common, hook] = out.map((p) => path.resolve(repoPath, p));
    return hook ? { common, hook } : null;
  } catch { return null; }
}

const readOrNull = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

/** The real path, following links, of a file that may not exist yet. */
function realPath(p) {
  try { return fs.realpathSync.native(p); } catch {
    const up = path.dirname(p);
    return up === p ? p : path.join(realPath(up), path.basename(p));
  }
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Is stripping switched on for the repo at `cwd`? True only for a `commit-msg` hook that names the strip script. */
export function isStripHookInstalled(cwd) {
  const p = gitPaths(cwd);
  if (!p) return false;
  try {
    // git ignores a hook that is not executable; Windows has no such bit.
    if (process.platform !== 'win32') fs.accessSync(p.hook, fs.constants.X_OK);
    return readOrNull(p.hook)?.includes(STRIP_SCRIPT) ?? false;
  } catch { return false; }
}

/** The same strip for messages that skip hooks (`--no-verify`), only where the repo has the hook. */
export const stripIfHooked = (text, cwd) => (isStripHookInstalled(cwd) ? stripAiCoAuthors(text) : text);

/**
 * @param {{name: string, path: string, stripAiCoAuthors?: boolean}} repo
 * @param {{dryRun?: boolean, uninstall?: boolean}} [opts]
 * @returns {{repo: string, path: string, action: string, error: string|null}|null} null when the target has not opted in
 */
export function installCommitMsgHook(repo, { dryRun = false, uninstall = false } = {}) {
  // Uninstall is not gated on the opt-in: switching the field off must not strand an installed hook.
  if (!uninstall && repo.stripAiCoAuthors !== true) return null;
  const result = { repo: `${repo.name} (commit-msg)`, path: repo.path, action: 'noop', error: null };
  const skip = (why) => ({ ...result, action: 'skip', error: why });
  if (!fs.existsSync(repo.path)) return skip('repo path does not exist');
  const p = gitPaths(repo.path);
  if (!p) return skip('git could not resolve the hooks folder');
  // A global or system core.hooksPath is shared with repos that never opted in. Links are followed before judging.
  const real = realPath(p.hook);
  if (!inside(real, realPath(p.common)) && !inside(real, realPath(path.resolve(repo.path)))) {
    return skip(`the hooks folder is outside this repo (${path.dirname(p.hook)}); add to its commit-msg yourself: ${CHAIN_LINE}`);
  }
  try {
    const existing = readOrNull(p.hook);
    if (existing !== null && !existing.includes(COMMIT_MSG_MARKER)) {
      if (!uninstall && existing.includes(STRIP_SCRIPT)) return result;   // already chained by its owner
      return skip(`a commit-msg hook of your own exists and is left as it is${uninstall ? '' : `; to chain, add: ${CHAIN_LINE}`}`);
    }
    if (uninstall) {
      if (existing === null) return result;
      if (!dryRun) fs.unlinkSync(p.hook);
      return { ...result, action: dryRun ? 'would-uninstall' : 'uninstalled' };
    }
    if (existing === COMMIT_MSG_HOOK) {
      if (!dryRun) fs.chmodSync(p.hook, 0o755);   // repairs a lost executable bit, which git reads as "no hook"
      return result;
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(p.hook), { recursive: true });
      fs.writeFileSync(p.hook, COMMIT_MSG_HOOK);
      fs.chmodSync(p.hook, 0o755);
    }
    return { ...result, action: dryRun ? (existing ? 'would-update' : 'would-install') : (existing ? 'updated' : 'installed') };
  } catch (e) {
    return { ...result, action: 'failed', error: `commit-msg hook not written (${e.code ?? e.message})` };
  }
}

/** The sync epilogue's lines: an opted-in target whose commits are not yet stripped. */
export function commitMsgEpilogueLines(repos) {
  return repos
    .filter((r) => r?.stripAiCoAuthors === true && r.path && fs.existsSync(r.path) && !isStripHookInstalled(r.path))
    .map((r) => `${r.name}: AI co-author lines are not stripped (no commit-msg hook) - npm run hooks:install -- --target ${r.alias ?? r.name}`);
}
