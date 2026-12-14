/**
 * @fileoverview Read the two input sets for reference liveness into verified snapshots, so no
 * scanner ever reopens a pathname.
 *
 * - agent context: AGENTS.md, CLAUDE.md (required) and the tracked path-rule / instruction files.
 * - memory: the direct `*.md` children of the harness memory dir. The dir itself may be a
 *   junction (an account's config dir often is); every entry is refused if it is not a plain file.
 *
 * @module scripts/lib/doc-ref-inputs
 */
import nodeFs from 'node:fs';
import path from 'node:path';
import { execFileSync } from './child-process.mjs';
import { LIMITS } from './doc-citations.mjs';

export const MEMORY_DOCUMENTS_PER_RUN = 1000;
const CONTEXT_REQUIRED = ['AGENTS.md', 'CLAUDE.md'];
const CONTEXT_DIRS = ['.claude/rules', '.github/instructions'];

export function readContextInputs(repoRoot, { fs = nodeFs, limits = LIMITS } = {}) {
  const inputs = [];
  const inputErrors = [];
  let listed = [];
  try {
    listed = execFileSync('git', ['ls-files', '-z', '--', ...CONTEXT_DIRS], {
      cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: limits.gitCallMs,
    }).split('\0').filter((f) => f.endsWith('.md'));
  } catch {
    inputErrors.push({ label: CONTEXT_DIRS.join(', '), reason: 'list-failed' });
  }
  for (const rel of [...CONTEXT_REQUIRED, ...listed]) {
    try {
      const abs = path.join(repoRoot, rel);
      if (fs.statSync(abs).size > limits.documentBytes) throw Object.assign(new Error('big'), { code: 'too-large' });
      inputs.push({ label: rel, text: fs.readFileSync(abs, 'utf8') });
    } catch (e) {
      inputErrors.push({ label: rel, reason: e.code ?? 'read-failed' });
    }
  }
  return { inputs, inputErrors };
}

/** Read one entry through one descriptor, only if it is still the file that was `lstat`ed. */
function readVerified(fs, abs, limits) {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return { reason: 'symlink-refused' };
  if (!st.isFile()) return { reason: 'not-a-file' };
  if (st.ino === 0) return { reason: 'identity-unavailable' };
  // O_NONBLOCK: a FIFO swapped in after the lstat must not hang the open.
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(abs, flags);
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev) return { reason: 'entry-changed' };
    if (now.size > limits.documentBytes) return { reason: 'document-too-large' };
    const buf = Buffer.alloc(limits.documentBytes + 1);
    let n = 0;
    for (let got = 1; got > 0 && n < buf.length; n += got) got = fs.readSync(fd, buf, n, buf.length - n, null);
    if (n > limits.documentBytes) return { reason: 'document-too-large' };
    return { text: buf.toString('utf8', 0, n) };
  } finally {
    fs.closeSync(fd);
  }
}

/** @returns {{inputs, inputErrors, entries: Set<string>}|null} null when the dir cannot be listed */
export function readMemoryInputs(dir, { fs = nodeFs, limits = LIMITS, maxDocuments = MEMORY_DOCUMENTS_PER_RUN } = {}) {
  let root;
  let names;
  try {
    root = fs.realpathSync(dir);
    names = fs.readdirSync(root).filter((n) => n.endsWith('.md')).sort();
  } catch {
    return null;
  }
  const inputs = [];
  const inputErrors = [];
  names.forEach((name, i) => {
    if (i >= maxDocuments) { inputErrors.push({ label: name, reason: 'document-budget' }); return; }
    try {
      const r = readVerified(fs, path.join(root, name), limits);
      if (r.reason) inputErrors.push({ label: name, reason: r.reason });
      else inputs.push({ label: name, text: r.text });
    } catch (e) {
      inputErrors.push({ label: name, reason: e.code ?? 'read-failed' });
    }
  });
  return { inputs, inputErrors, entries: new Set(names) };
}
