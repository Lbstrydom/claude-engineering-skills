/**
 * @fileoverview The filesystem half of `fleet handover`: path safety (R1-H1), the file probe and receive decision table,
 * and the account-wide harness-memory inventory. Split from `handover.mjs`, which re-exports the public names.
 *
 * No link is ever followed. Stated limit: a PARENT directory swapped for a link while a walk is inside it is not caught
 * (that needs `openat`, which Node does not expose); the final component is (`readRegularFile`).
 *
 * @module scripts/lib/fleet/handover-fs
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from '../canonical-hash.mjs';
import { SLUG_RE } from '../harness-paths.mjs';

/** A manifest rel path → its segments, or null when it could escape (absolute, `..`, `\`, `:`, NUL). */
export function safeRelSegments(rel) {
  if (typeof rel !== 'string' || rel === '' || rel.startsWith('/')) return null;
  const segs = rel.split('/');
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..' || /[\\:\0]/.test(s)) return null;
  }
  return segs;
}

/** Does a `path.relative` result leave its root? A child NAMED `..notes` does not. */
export const isOutside = (rel) => rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);

/** First symlink/junction among EXISTING components strictly below `rootReal` on the way to `target`. */
export function linkBelow(rootReal, target) {
  const rel = path.relative(rootReal, target);
  if (!rel || isOutside(rel)) return target; // outside the root: refuse
  let cur = rootReal;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
    let st;
    try { st = fs.lstatSync(cur); } catch (e) { if (e.code === 'ENOENT') return null; return cur; }
    if (st.isSymbolicLink()) return cur;
  }
  return null;
}

/** The bytes of the regular file AT `p`: a link, or anything swapped in between the check and the open, throws with `code`. */
export function readRegularFile(p, { fsImpl = fs } = {}) {
  const refuse = (code) => Object.assign(new Error(`${p}: ${code}`), { code });
  const before = fsImpl.lstatSync(p, { bigint: true });
  if (before.isSymbolicLink()) throw refuse('link');
  if (!before.isFile()) throw refuse('not-a-file');
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fsImpl.constants;
  const fd = fsImpl.openSync(p, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const now = fsImpl.fstatSync(fd, { bigint: true });
    if (!now.isFile() || now.dev !== before.dev || now.ino !== before.ino) throw refuse('changed-during-read');
    return fsImpl.readFileSync(fd);
  } finally { fsImpl.closeSync(fd); }
}

/** One probe: absent | file(hash) | error(reason) (R2-M2). Never follows a link. */
export function probeFile(p) {
  try { return { kind: 'file', hash: sha256Hex(readRegularFile(p)) }; } catch (e) {
    return e.code === 'ENOENT' ? { kind: 'absent' } : { kind: 'error', reason: e.code ?? 'read-failed' };
  }
}

/**
 * The receive decision table (R1-M1 + R2-M2), evaluated in order; first match wins.
 * @param {string} P prepared hash
 * @param {{kind: string, hash?: string, reason?: string}} D destination probe
 * @param {() => {kind: string, hash?: string, reason?: string}} readS current-source probe (lazy: rule 2 never reads it)
 * @returns {{outcome: string, write: boolean, human: boolean, sourceHash?: string, reason?: string}}
 */
export function decideFile(P, D, readS) {
  if (D.kind === 'error') return { outcome: 'destination-unreadable', write: false, human: true, reason: D.reason };
  if (D.kind === 'file' && D.hash === P) return { outcome: 'present', write: false, human: false };
  const S = readS();
  if (S.kind === 'error') return { outcome: D.kind === 'absent' ? 'source-unreadable' : 'undetermined', write: false, human: true, reason: S.reason };
  if (D.kind === 'absent') {
    if (S.kind === 'absent') return { outcome: 'source-missing', write: false, human: true };
    return S.hash === P
      ? { outcome: 'copied', write: true, human: false, sourceHash: S.hash }
      : { outcome: 'copied-source-changed', write: true, human: false, sourceHash: S.hash };
  }
  if (S.kind === 'file' && D.hash === S.hash) return { outcome: 'present-source-changed', write: false, human: false };
  return { outcome: 'conflict', write: false, human: true };
}

// ── inventory ───────────────────────────────────────────────────────────────

/** Regular files under `dir` (posix rel paths); links and specials are skipped with a reason. */
function walkMemory(dir) {
  const files = []; const skipped = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(abs, e.name);
      if (e.isSymbolicLink()) { skipped.push({ rel: r, reason: 'link' }); continue; }
      if (e.isDirectory()) { walk(p, r); continue; }
      if (!e.isFile()) { skipped.push({ rel: r, reason: 'not-a-file' }); continue; }
      const buf = readRegularFile(p);
      files.push({ rel: r, sha256: sha256Hex(buf), bytes: buf.length });
    }
  };
  walk(dir, '');
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, skipped };
}

/** Every `projects/*\/memory` under the config root (account-wide, independent of the invoking repo). */
export function collectMemory(configDir) {
  const projects = path.join(configDir, 'projects');
  let entries = [];
  const memory = []; const anomalies = []; const errors = [];
  try {
    // A linked `projects` is never traversed: the inventory is then NOT measured, and says so.
    if (fs.lstatSync(projects).isSymbolicLink()) errors.push({ dirName: 'projects', reason: 'link' });
    else entries = fs.readdirSync(projects, { withFileTypes: true });
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // Classify BEFORE filtering: a linked project dir is reported, never dropped as if it held no memory.
  for (const e of entries) if (e.isSymbolicLink()) anomalies.push({ kind: 'project-is-link', detail: e.name });
  const names = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  for (const dirName of names.sort()) {
    const mem = path.join(projects, dirName, 'memory');
    // ENOENT = this project simply has no memory (most are transcript-only). ANY other failure means the
    // inventory was NOT measured, and must be said — never read as "no memory here" (audit R1-H5/H10).
    let st; try { st = fs.lstatSync(mem); } catch (e) { if (e.code !== 'ENOENT') errors.push({ dirName, reason: e.code ?? 'lstat-failed' }); continue; }
    if (st.isSymbolicLink()) { anomalies.push({ kind: 'memory-is-link', detail: dirName }); continue; }
    if (!st.isDirectory()) continue;
    if (!SLUG_RE.test(dirName)) { anomalies.push({ kind: 'unsafe-slug', detail: dirName }); continue; }
    let walked;
    try { walked = walkMemory(mem); } catch (e) { errors.push({ dirName, reason: e.code ?? 'read-failed' }); continue; }
    const { files, skipped } = walked;
    memory.push({ dirName, files, skipped });
    if (!files.some((f) => f.rel === 'MEMORY.md')) anomalies.push({ kind: 'no-memory-index', detail: dirName });
    if (/--claude-worktrees-/.test(dirName)) anomalies.push({ kind: 'memory-under-worktree-slug', detail: dirName });
  }
  const byLower = new Map();
  for (const m of memory) byLower.set(m.dirName.toLowerCase(), [...(byLower.get(m.dirName.toLowerCase()) ?? []), m.dirName]);
  for (const group of byLower.values()) if (group.length > 1) anomalies.push({ kind: 'case-duplicate-slugs', detail: group.join(' ~ ') });
  return { memory, anomalies, errors };
}
