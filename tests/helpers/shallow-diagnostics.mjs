/**
 * @fileoverview What only a TEST may print about flake a64c1d9e0b7f: the current `.git/shallow`, the commit subjects behind its oids
 * (a fixture subject names the test that wrote it) and the git processes still running. Production records the file's facts at the
 * probe (`shallowProbe.shallowFile`); this adds the rest to the failing assertion. Never throws: a diagnostic must not replace the
 * failure it explains.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sanitizeGitEnv } from '../../scripts/lib/git-env-sanitize.mjs';

// An inherited GIT_DIR / GIT_COMMON_DIR outranks `-C` and would report another repository.
const run = (cmd, args, env) => execFileSync(cmd, args, { env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, windowsHide: true });
const attempt = (fn) => { try { return fn(); } catch (err) { return `unavailable (${err.code ?? err.status ?? 'error'})`; } };

/** The first 4 KiB only: the file under suspicion may have been replaced by an enormous one. */
function head(file) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(4096); return buf.toString('utf-8', 0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
}

const SUBCOMMANDS = new Set(['fetch', 'pull', 'clone', 'push', 'gc', 'maintenance', 'repack', 'fetch-pack', 'upload-pack', 'index-pack', 'pack-objects', 'worktree', 'update-ref', 'log', 'rev-parse', 'cat-file', 'show', 'status', 'diff', 'commit', 'add', 'init', 'config', 'remote']);

/** `pid ppid seconds git <known subcommand> <option NAMES>`, or null for a non-git process. Values and operands are dropped. */
export function summariseGitProcess(line) {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)(.*)$/.exec(line);
  if (!m || !/(?:^|[\\/])git(?:-[a-z-]+)?(?:\.exe)?$/.test(m[4])) return null;
  const words = m[5].split(/\s+/).filter(Boolean);
  const kept = words.map((w) => (SUBCOMMANDS.has(w) ? w : /^--?[A-Za-z][A-Za-z-]*(?==|$)/.exec(w)?.[0])).filter(Boolean);
  return `${m[1]} ${m[2]} ${m[3]}s ${path.basename(m[4])} ${kept.join(' ')}`.trim();
}

/**
 * Command lines are NEVER printed as they are: a remote URL or `-c http.extraHeader` can carry a credential into a CI log.
 *
 * @param {string} root  the source checkout the sync read
 * @param {string} output  the sync's output
 * @returns {string} '' unless the output says the history was incomplete
 */
export function shallowReport(root, output) {
  if (!/history-incomplete/.test(String(output))) return '';
  const git = (args) => run('git', ['-C', root, ...args], sanitizeGitEnv(root));
  const file = attempt(() => path.resolve(root, git(['rev-parse', '--git-common-dir']).replace(/\r?\n$/, ''), 'shallow'));
  const now = attempt(() => `mtime ${fs.statSync(file).mtime.toISOString()}`);
  // The oids the PROBE captured (printed in the abort block) come first: the file may be gone or replaced by now.
  const captured = /"oids":\[([^\]]*)\]/.exec(String(output))?.[1].match(/[0-9a-f]{40,64}/g) ?? [];
  const current = captured.length ? [] : String(attempt(() => head(file))).match(/^[0-9a-f]{40,64}$/gm) ?? [];
  const commits = [...captured, ...current].slice(0, 5)
    .map((o) => attempt(() => git(['log', '-1', '--no-walk', '--format=%h %cI %an: %s', o]).trim()));
  const procs = process.platform === 'win32' ? 'not collected on win32'
    : attempt(() => run('ps', ['-eo', 'pid,ppid,etimes,args']).split('\n').map(summariseGitProcess).filter(Boolean).slice(0, 20).join('\n') || 'none');
  return `\n--- a64c1d9e0b7f shallow diagnostics ---\nshallow file now: ${now}\ncommits (${captured.length ? 'captured at the probe' : 'current file'}):\n${commits.join('\n') || 'none'}\ngit processes:\n${procs}\n`;
}
