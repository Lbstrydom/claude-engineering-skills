/**
 * @fileoverview Core file I/O utilities + barrel re-exports.
 *
 * Core: atomic writes, path normalization, safe parsing, readFileOrDie, writeOutput.
 * Re-exports: audit-scope, diff-annotation, plan-paths (backward compat for all 19+ importers).
 *
 * @module scripts/lib/file-io
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { retrySync } from './retry-transient-fs.mjs';

// ── Atomic File Writes ──────────────────────────────────────────────────────
// Write to a temp file in the same directory, then rename for crash-safety.

/**
 * Real implementation body, parameterized over the fs functions so tests
 * can inject a failing renameFn/unlinkFn and exercise the whole function
 * (symlink-following, mkdirSync, temp-write, retry-wrapped rename,
 * cleanup-on-failure) rather than mocking at the module boundary.
 */
export function atomicWriteFileSyncImpl(filePath, data, {
  mode,
  exclusive = false,
  renameFn = fs.renameSync,
  unlinkFn = fs.unlinkSync,
  linkFn = fs.linkSync,
} = {}) {
  let absPath = path.resolve(filePath);
  // Gemini-r3-r2 G1: symlink preservation. If the target is a symlink
  // (common for dotfiles managed by stow / chezmoi / etc., e.g. ~/.audit-loop.env
  // → ~/dotfiles/audit-loop.env), follow it to the physical target so the
  // atomic rename replaces the file's CONTENTS, not the symlink itself.
  // Without this, the rename destroys the symlink and breaks the operator's
  // dotfile manager. Best-effort: if lstat/realpath errors, fall through.
  let isLink = false;
  try { isLink = fs.lstatSync(absPath).isSymbolicLink(); } catch { /* target doesn't exist yet — first write */ }
  // An exclusive write must see the link itself as "already there", so it is followed only for a replacing write.
  if (isLink && !exclusive) absPath = followSymlink(absPath);
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  // Collision-resistant AND created exclusively (`wx`): a temp name left behind (a failed post-link cleanup) is still a hard link to
  // a published file, and re-opening a predictable name would truncate that file through the link.
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`);
  // Forward mode to fs.writeFileSync so the temp file is created with the
  // requested permission bits AT OPEN — secure-mode-at-create for secrets
  // files (plan: docs/plans/shared-cloud-config.md Gemini-G4). Default
  // (mode undefined) preserves Node's prior open-with-umask behaviour.
  const writeOpts = mode !== undefined ? { encoding: 'utf-8', mode, flag: 'wx' } : { encoding: 'utf-8', flag: 'wx' };
  let published = false;   // the exclusive link succeeded: the destination EXISTS, so a later cleanup failure must not read as a failed write
  try {
    fs.writeFileSync(tmpPath, data, writeOpts);
    if (exclusive) {
      // No-clobber enforced by the FILESYSTEM, not by a prior existence check.
      // `link` fails EEXIST atomically if the destination already exists, so
      // there is no window between the test and the write. A caller that does
      // `if (!existsSync(f)) atomicWrite(f)` has exactly that window, and
      // `rename` then clobbers whatever appeared in it — the guarantee reads as
      // enforced while being advisory. `link` keeps both properties: the
      // content is complete before it is ever visible under the final name.
      retrySync(() => linkFn(tmpPath, absPath));
      published = true;
      unlinkFn(tmpPath);      // the link is the file now; drop the temp name
    } else {
      retrySync(() => renameFn(tmpPath, absPath));
    }
  } catch (err) {
    if (published) {   // committed: report the stray temp name, never the write as failed
      process.stderr.write(`  [atomic-write] ${absPath} was written; its temp name ${tmpPath} could not be removed: ${err.message}\n`);
      return;
    }
    try { unlinkFn(tmpPath); } catch (cleanupErr) {
      process.stderr.write(`  [atomic-write] Temp file cleanup failed: ${cleanupErr.message}\n`);
    }
    throw err;
  }
}

/**
 * @param {string} filePath
 * @param {string} data
 * @param {{mode?: number, exclusive?: boolean}} [opts] - `exclusive: true` makes
 *   the write fail with `EEXIST` rather than replace an existing file, without a
 *   check-then-write race. Default (false) is today's atomic replace.
 */
/**
 * The file a link names. A DANGLING link is refused: replacing it would destroy the link, and writing through it would mean
 * re-implementing the filesystem's own target resolution (`..` after another link) for a file that is not there.
 */
function followSymlink(linkPath) {
  try { return fs.realpathSync(linkPath); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    throw new Error(`[file-io] refusing to write ${linkPath}: it is a symlink whose target does not exist. Create the target, or remove the link.`);
  }
}

export function atomicWriteFileSync(filePath, data, { mode, exclusive } = {}) {
  atomicWriteFileSyncImpl(filePath, data, { mode, exclusive });
}

export const _internals = { atomicWriteFileSyncImpl };

// ── Line-ending canonicalization ────────────────────────────────────────────

/**
 * Fold CRLF to LF for hashing and byte comparison. Replaces ONLY the byte
 * sequence `0x0D 0x0A` with `0x0A`.
 *
 * **Use this before hashing or comparing any file whose committed form is
 * LF-pinned.** `.gitattributes` pins `* text=auto eol=lf`, so line endings are
 * git's business, not content — but a working tree can still hold CRLF (a
 * checkout that raced its own `.gitattributes`, an editor, a tool that wrote
 * `os.EOL`). Git reports such a file CLEAN because it normalizes on compare, so
 * a raw-byte hash disagrees with git about whether two files are the same. That
 * has now broken two generators: `skills.manifest.json`'s `bundleVersion`
 * tracked local line endings until it was canonicalized, and
 * `regenerate-skill-copies.mjs` reported all 67 destination files as differing
 * from identical sources.
 *
 * Byte-level by contract. Every other byte passes through untouched — a lone
 * `CR`, a BOM, UTF-8 multibyte sequences, even non-UTF-8 bytes. We do NOT
 * decode to a string first: decoding would silently rewrite malformed UTF-8,
 * widening a comparison helper into a normalizer.
 *
 * NOT for raw-byte integrity checks where the exact bytes on the wire are the
 * contract (transfer-corruption detection) — canonicalizing there would mask
 * the very corruption being looked for.
 *
 * @param {Buffer} buf
 * @returns {Buffer} a new Buffer (never the input) with CRLF folded to LF
 */
export function canonicalizeEol(buf) {
  const out = Buffer.allocUnsafe(buf.length);
  let w = 0;
  for (let r = 0; r < buf.length; r++) {
    // Fold CR only when it is immediately followed by LF; a lone CR survives.
    if (buf[r] === 0x0d && r + 1 < buf.length && buf[r + 1] === 0x0a) continue;
    out[w++] = buf[r];
  }
  return out.subarray(0, w);
}

// ── Path Normalization ──────────────────────────────────────────────────────

/**
 * Canonicalize file paths to cwd-relative, forward-slash, lowercase form.
 * @param {string} p - File path (absolute or relative)
 * @returns {string} Normalized path
 */
export function normalizePath(p) {
  const resolved = path.resolve(p);
  const cwdPrefix = path.resolve('.');
  // `path.relative`, NOT a string strip. `resolved.replace(cwdPrefix, '')` is a
  // plain substring removal, so a SIBLING directory sharing the cwd's name as a
  // prefix was silently mangled: with cwd `/repo`, `/repo2/file.mjs` became
  // `2/file.mjs` — a path that is not the input, not inside the repo, and looks
  // like a valid relative path to every downstream consumer that uses this as a
  // dedup key. Paths genuinely inside cwd are unaffected (path.relative returns
  // the same value the strip did); only the mangled case changes, and it now
  // stays recognisably outside via a leading `../`.
  let rel = path.relative(cwdPrefix, resolved);
  // A different Windows drive has no relative form — path.relative returns an
  // absolute path. Keep it absolute rather than pretending it is repo-relative.
  if (path.isAbsolute(rel)) rel = resolved;
  return rel.replaceAll(/\\/g, '/').replace(/^\//, '').toLowerCase();
}

// ── Safe Parsing ────────────────────────────────────────────────────────────

/** Safe parseInt with fallback for NaN. */
export function safeInt(val, fallback) {
  const n = Number.parseInt(val, 10);
  return Number.isNaN(n) ? fallback : n;
}

// ── File Helpers ────────────────────────────────────────────────────────────

export function readFileOrDie(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    console.error(`Error: File not found: ${resolved}`);
    process.exit(1);
  }
  return fs.readFileSync(resolved, 'utf-8');
}

// ── Output Helpers ──────────────────────────────────────────────────────────

/**
 * Write output to file or stdout.
 * @param {object} data
 * @param {string} outPath
 * @param {string} summaryLine
 */
export function writeOutput(data, outPath, summaryLine, { noClobber = false } = {}) {
  const json = JSON.stringify(data, null, 2);
  if (outPath) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (noClobber) atomicWriteFileSync(abs, json, { exclusive: true });   // complete content or nothing, and an existing target fails EEXIST
    else fs.writeFileSync(abs, json, 'utf-8');
    process.stderr.write(`  [out] Results written to ${abs}\n`);
    console.log(summaryLine);
  } else {
    console.log(json);
  }
}

// ── Barrel Re-exports (backward compat) ─────────────────────────────────────
// All 19+ importers of file-io.mjs continue working unchanged.

export { isSensitiveFile, isAuditInfraFile, resolveInfraScope, readFilesAsContext, readFilesAsContextDetailed, renderedNoFileBodies, mergeCodeRenderStats, classifyFiles, safeReadFile, auditSubjectFileGuard, formatScopeAccountingLine, formatFileScopeLine, resolveEffectiveScope, AUDIT_INFRA_BASENAMES, MAX_FILE_SIZE } from './audit-scope.mjs';
export { parseDiffFile, parseDiffContent, decodeDiffBytes, readFilesAsAnnotatedContext, getCommentStyle } from './diff-annotation.mjs';
export { extractPlanPaths, mergeScopeFiles } from './plan-paths.mjs';

// ── Small file helpers ──────────────────────────────────────────────────────

/** A file's UTF-8 text, or null when it cannot be read for any reason. */
export const readTextOrNull = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

/**
 * A file's line count (`split('\n').length` of its text), read in fixed-size chunks so a huge file is never held in memory.
 * Null when it cannot be read, is not a regular file, or is over `maxBytes` (about where a whole-file string read fails).
 * Reads at most the size seen at open, so a file that keeps growing cannot hold the caller.
 */
export function countLinesOrNull(p, { chunkBytes = 64 * 1024, maxBytes = 512 * 1024 * 1024 } = {}) {
  let fd;
  try {
    // Non-blocking, so opening a FIFO returns at once; the type is then read from the descriptor, not the path.
    fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    let left = st.size;
    // A virtual file reports size 0 and still has content: that is unknown, not one line.
    if (left === 0) return fs.readSync(fd, Buffer.alloc(1), 0, 1, null) === 0 ? 1 : null;
    const buf = Buffer.allocUnsafe(chunkBytes);
    let lines = 1;
    while (left > 0) {
      const n = fs.readSync(fd, buf, 0, Math.min(chunkBytes, left), null);
      if (n === 0) break; // truncated while reading
      left -= n;
      const chunk = buf.subarray(0, n);
      for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) lines++;
    }
    return lines;
  } catch {
    return null;
  } finally {
    // A failed close does not undo a completed count, and must not escape the null contract.
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nothing to recover */ }
  }
}

/** Two-space JSON plus a trailing newline, written atomically (the parent directory is created). */
export const atomicWriteJsonSync = (file, value) => atomicWriteFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** Append + fsync: once this returns the record is on the device; a crash mid-call can lose that record, never an earlier one. */
export function appendDurably(file, text) {
  const fd = fs.openSync(file, 'a');
  try {
    const buf = Buffer.from(text);
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

/**
 * Sync a directory, so a file just created in it survives a power loss. Skipped on win32 (a directory cannot be opened for
 * fsync there, so only the file's own fsync holds). Elsewhere only "this filesystem does not support it" is tolerated.
 */
export function fsyncDirSync(dir, { platform = process.platform, fsImpl = fs } = {}) {
  if (platform === 'win32') return;
  let fd;
  try {
    fd = fsImpl.openSync(dir, 'r');
    fsImpl.fsyncSync(fd);
  } catch (err) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR'].includes(err.code)) throw err;
  } finally {
    if (fd !== undefined) fsImpl.closeSync(fd);
  }
}

/**
 * `mkdir -p` that survives a power loss: each directory it created is also synced into its parent. The new leaf itself is
 * the caller's to sync, after writing into it.
 */
export function mkdirDurableSync(dir, { platform = process.platform, fsImpl = fs } = {}) {
  const leaf = path.resolve(dir);
  const made = fsImpl.mkdirSync(leaf, { recursive: true });
  if (!made) return;
  // Windows answers `mkdirSync` with a `\\?\` path: compare both sides in that form.
  const stop = path.toNamespacedPath(path.dirname(path.resolve(made)));
  for (let d = path.dirname(leaf); ; d = path.dirname(d)) {
    fsyncDirSync(d, { platform, fsImpl });
    if (path.toNamespacedPath(d) === stop || d === path.dirname(d)) return;
  }
}

const absent = (err) => err.code === 'ENOENT' || err.code === 'ENOTDIR';
const MAX_LINK_HOPS = 40;

/**
 * Where a write to `p` would actually land: every existing link is followed (dangling ones too) and segments that do not
 * exist yet are appended unchanged. Throws on anything but "not there", so a caller that cannot tell refuses.
 */
function destinationOf(p, hops = 0) {
  // `..` is collapsed as text, the same reading `atomicWriteFileSync` gives its target: a check and a write never differ.
  const abs = path.resolve(p);
  const parent = path.dirname(abs);
  if (parent === abs) return abs;
  const here = path.join(destinationOf(parent, hops), path.basename(abs));
  let st;
  try { st = fs.lstatSync(here); } catch (err) { if (absent(err)) return here; throw err; }
  if (!st.isSymbolicLink()) return fs.realpathSync.native(here);
  if (hops >= MAX_LINK_HOPS) throw new Error(`too many symbolic links resolving ${p}`);
  return destinationOf(path.resolve(path.dirname(here), fs.readlinkSync(here)), hops + 1);
}

/**
 * Would writing to `a` and to `b` touch the same file? Compares destinations ignoring case on every platform (whether a mount
 * folds case is not knowable from the platform, and refusing two names that differ only by case costs nothing), then device and inode
 * so a hard link is caught.
 */
export function isSameFile(a, b) {
  const key = (p) => p.toLowerCase();
  const [da, db] = [destinationOf(a), destinationOf(b)];
  if (key(da) === key(db)) return true;
  const statOf = (p) => { try { return fs.statSync(p, { bigint: true }); } catch (err) { if (absent(err)) return null; throw err; } };
  const [sa, sb] = [statOf(da), statOf(db)];
  return Boolean(sa && sb && sa.dev === sb.dev && sa.ino === sb.ino);
}
