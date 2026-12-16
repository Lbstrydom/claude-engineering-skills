/**
 * @fileoverview Per-file freshness of the requirements ledger: which version of a file a rule was read from.
 * Plan: docs/plans/rules-in-audits.md §2.2.
 *
 * One sha256 per file, stored in `ledger.json` as `fileHashes`. It is the hash of the file's bytes with CR+LF folded
 * to LF (`canonicalizeEol`), so a Windows and a Linux checkout of one commit agree.
 *
 * @module scripts/lib/requirements/freshness
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalizeEol } from '../file-io.mjs';
import { spawnSync } from '../child-process.mjs';
import { sanitizeGitEnv } from '../git-env-sanitize.mjs';
import { makeGitRunner, resolveRangeSnapshot, execFailed, isGitObjectId } from '../worktree-identity.mjs';

/**
 * The ledger's hash of a file's content.
 * @param {Buffer|string} content the file's bytes (a string is taken as UTF-8)
 * @returns {string} 64 lower-case hex characters
 */
export function contentHash(content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf-8');
  return crypto.createHash('sha256').update(canonicalizeEol(bytes)).digest('hex');
}

// ── Phase 4: is a rule still true of the code the audit compares it with (plan §2.2) ──

const FORK_SHA = /^[0-9a-f]{40}$/;
const short = (sha) => String(sha).slice(0, 12);

/**
 * The commit a rule is compared with: where the audited branch left the default branch. Rules describe main, so the
 * audit's own base (which on a later commit of a branch already holds the branch's earlier edits) is the wrong "before".
 *
 * 1. The audit's base: a full commit id is used as given; anything else (`HEAD~1` on a later round) is inferred the way
 *    round 1 infers it, by `resolveRangeSnapshot` (HEAD when the tree has changes, else HEAD~1).
 * 2. `git merge-base <base> origin/<default branch>`.
 * 3. No such remote branch: the audit's base, with a note.
 *
 * @param {{baseDir: string, auditBase?: string|null, workingTreeDirty?: boolean}} args
 * @returns {{ok: true, forkSha: string, baseSha: string, note: string|null}|{ok: false, reason: string}}
 */
export function resolveForkPoint({ baseDir, auditBase = null, workingTreeDirty = false }) {
  const run = makeGitRunner(baseDir);
  const snap = resolveRangeSnapshot({ explicitBase: isGitObjectId(auditBase) ? auditBase : null, workingTreeDirty: Boolean(workingTreeDirty), run });
  if (!snap.ok) return { ok: false, reason: `the audit's base could not be resolved (${snap.reason}${snap.detail ? `: ${snap.detail}` : ''})` };
  // Asked here, not through test-tier-git.mjs: that module pulls the CES-only tier machinery into the consumer sync.
  const head = run(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const ref = (!execFailed(head) && head.status === 0 && String(head.stdout).trim()) || 'origin/main';
  const mb = run(['merge-base', snap.baseSha, ref]);
  const fork = execFailed(mb) || mb.status !== 0 ? '' : String(mb.stdout).trim();
  if (!FORK_SHA.test(fork)) {
    return { ok: true, forkSha: snap.baseSha, baseSha: snap.baseSha, note: `no fork point with ${ref}; rules are compared with the audit's base ${short(snap.baseSha)}` };
  }
  return {
    ok: true, forkSha: fork, baseSha: snap.baseSha,
    note: fork === snap.baseSha ? null : `rules are compared with the fork point ${short(fork)}, not the audit's base ${short(snap.baseSha)}`,
  };
}

/**
 * Hash `paths` as they are at `commit`, with one `git cat-file --batch` call. A path absent there maps to null.
 * @returns {{ok: true, hashes: Map<string, string|null>}|{ok: false, reason: string}}
 */
export function hashesAtCommit({ baseDir, commit, paths }) {
  const list = [...new Set(paths)];
  const hashes = new Map();
  if (!list.length) return { ok: true, hashes };
  // A newline would split one request into two; a path that cannot be asked for cannot be verified.
  const askable = list.filter((p) => !/[\r\n]/.test(p));
  const askSet = new Set(askable);
  for (const p of list) if (!askSet.has(p)) hashes.set(p, null);
  const res = spawnSync('git', ['cat-file', '--batch'], {
    cwd: baseDir, env: sanitizeGitEnv(baseDir), input: askable.map((p) => `${commit}:${p}\n`).join(''), maxBuffer: 1 << 30,
  });
  if (res.error || res.status !== 0 || !Buffer.isBuffer(res.stdout)) {
    return { ok: false, reason: `git cat-file failed (${res.error?.message ?? `exit ${res.status}: ${String(res.stderr).trim().split('\n')[0]}`})` };
  }
  const buf = res.stdout;
  let at = 0;
  for (const p of askable) {
    const eol = buf.indexOf(0x0a, at);
    if (eol < 0) return { ok: false, reason: 'git cat-file output ended early' };
    const header = buf.toString('utf-8', at, eol);
    at = eol + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) { hashes.set(p, null); continue; } // "<spec> missing"
    const size = Number(m[2]);
    if (m[1] !== 'blob') { hashes.set(p, null); } else hashes.set(p, contentHash(buf.subarray(at, at + size)));
    at += size + 1;
  }
  return { ok: true, hashes };
}

/** Hash `paths` as they are on disk under `baseDir` (a plan audit or brainstorm has no diff to compare). */
export function hashesOnDisk({ baseDir, paths }) {
  const hashes = new Map();
  for (const p of new Set(paths)) {
    try { hashes.set(p, contentHash(fs.readFileSync(path.join(baseDir, p)))); } catch { hashes.set(p, null); }
  }
  return { ok: true, hashes };
}

/**
 * Split rules into the ones whose files still hold what was read and the ones to hide. A rule is current when EVERY file in
 * its provenance has a recorded hash equal to the file's hash now; one hash per file is enough because `reconcile` replaces
 * or drops a rule whenever any of its files is read again.
 *
 * @param {{rules: object[], fileHashes?: Record<string,string>, current: Map<string,string|null>}} args
 * @returns {{fresh: object[], staleCount: number, noHashCount: number}}
 */
export function partitionByFreshness({ rules, fileHashes = {}, current }) {
  const fresh = [];
  let staleCount = 0, noHashCount = 0;
  for (const rule of rules) {
    const files = [...new Set((rule.provenance || []).map((p) => p.file))];
    if (!files.length || files.some((f) => !fileHashes[f])) { noHashCount += 1; continue; }
    if (files.every((f) => current.get(f) === fileHashes[f])) fresh.push(rule); else staleCount += 1;
  }
  return { fresh, staleCount, noHashCount };
}

/** The one line a block carries when rules were left out for freshness; null when none were. */
export function hiddenLine({ staleCount = 0, noHashCount = 0, unverifiedCount = 0, unverifiedReason = '' }) {
  const n = staleCount + noHashCount + unverifiedCount;
  if (!n) return null;
  const parts = [];
  if (staleCount) parts.push(`${staleCount} from files changed since their rules were read`);
  if (noHashCount) parts.push(`${noHashCount} with no recorded content`);
  if (unverifiedCount) parts.push(`${unverifiedCount} that could not be checked${unverifiedReason ? ` (${unverifiedReason})` : ''}`);
  return `${n} in-scope rule(s) hidden: ${parts.join(', ')}`;
}
