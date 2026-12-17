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
import { sanitizeGitEnv } from './git-env-sanitize.mjs';

export const MEMORY_DOCUMENTS_PER_RUN = 1000;
/** Past this multiple of the budget the directory is not a memory dir; refuse it unlisted. */
const ENTRY_CEILING_FACTOR = 10;
const CONTEXT_REQUIRED = ['AGENTS.md', 'CLAUDE.md'];
const CONTEXT_DIRS = ['.claude/rules', '.github/instructions'];

/**
 * The slim file Claude may load instead of AGENTS.md, as the context config declares it (check-context-drift);
 * read only when tracked. A path outside the repo is the drift check's finding, not a listing failure here.
 */
function declaredSlimImport(repoRoot, fs, limits) {
  let declared;
  try { declared = JSON.parse(readVerified(fs, path.join(repoRoot, '.claude-context-allowlist.json'), limits).text).slimImport?.path; }
  catch { return []; }   // no config, or one the drift check reports as invalid
  if (typeof declared !== 'string' || !declared) return [];
  const rel = path.posix.normalize(declared);
  return path.isAbsolute(rel) || rel.startsWith('..') || rel.startsWith(':') ? [] : [`:(literal)${rel}`];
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

/** One verified read, filed as a snapshot or as an input error. */
function readInto({ inputs, inputErrors }, fs, abs, label, limits) {
  try {
    const r = readVerified(fs, abs, limits);
    if (r.reason) inputErrors.push({ label, reason: r.reason });
    else inputs.push({ label, text: r.text });
  } catch (e) {
    inputErrors.push({ label, reason: e.code ?? 'read-failed' });
  }
}

export function readContextInputs(repoRoot, { fs = nodeFs, limits = LIMITS } = {}) {
  const inputs = [];
  const inputErrors = [];
  let listed = [];
  try {
    listed = execFileSync('git', ['ls-files', '-z', '--', ...CONTEXT_DIRS, ...declaredSlimImport(repoRoot, fs, limits)], {
      cwd: repoRoot, env: sanitizeGitEnv(repoRoot), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: limits.gitCallMs,
    }).split('\0').filter((f) => f.endsWith('.md'));
  } catch {
    inputErrors.push({ label: CONTEXT_DIRS.join(', '), reason: 'list-failed' });
  }
  [...CONTEXT_REQUIRED, ...listed].forEach((rel, i) => {
    if (i >= limits.documentsPerRun) inputErrors.push({ label: rel, reason: 'document-budget' });
    else readInto({ inputs, inputErrors }, fs, path.join(repoRoot, rel), rel, limits);
  });
  return { inputs, inputErrors };
}

/** Documents named on the command line: a link is followed once, then read like every other input. */
export function readNamedInputs(docs, { fs = nodeFs, limits = LIMITS } = {}) {
  const out = { inputs: [], inputErrors: [] };
  docs.forEach((d, i) => {
    if (i >= limits.documentsPerRun) { out.inputErrors.push({ label: d, reason: 'document-budget' }); return; }
    try { readInto(out, fs, fs.realpathSync(d), d, limits); }
    catch (e) { out.inputErrors.push({ label: d, reason: e.code ?? 'read-failed' }); }
  });
  return out;
}

/** Entry by entry, so a huge directory is refused rather than materialised. Null past the ceiling. */
function listMarkdown(fs, root, ceiling) {
  const dir = fs.opendirSync(root);
  try {
    const names = [];
    let seen = 0;
    for (let e = dir.readSync(); e !== null; e = dir.readSync()) {
      if (++seen > ceiling) return null;
      if (e.name.endsWith('.md')) names.push(e.name);
    }
    return names.sort();
  } finally {
    dir.closeSync();
  }
}

/** @returns {{inputs, inputErrors, entries: Set<string>}|null} null when the dir cannot be listed */
export function readMemoryInputs(dir, { fs = nodeFs, limits = LIMITS, maxDocuments = MEMORY_DOCUMENTS_PER_RUN } = {}) {
  let root;
  let names;
  try {
    root = fs.realpathSync(dir);
    names = listMarkdown(fs, root, maxDocuments * ENTRY_CEILING_FACTOR);
    if (!names) return null;
  } catch {
    return null;
  }
  const inputs = [];
  const inputErrors = [];
  names.forEach((name, i) => {
    if (i >= maxDocuments) { inputErrors.push({ label: name, reason: 'document-budget' }); return; }
    readInto({ inputs, inputErrors }, fs, path.join(root, name), name, limits);
  });
  return { inputs, inputErrors, entries: new Set(names) };
}
