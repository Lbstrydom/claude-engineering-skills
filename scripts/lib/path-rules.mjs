/**
 * @fileoverview The one reader of path-scoped rule files (`.claude/rules/*.md`): the native Claude Code format,
 * with the `applyTo` twin Copilot reads. Shared by the audit injection (`audit/path-rules-context.mjs`), the
 * gate-contract `statedIn` check and the twins test, so they cannot disagree on what a valid rule is.
 *
 * A rule with no `paths:` is UNCONDITIONAL (Claude Code loads it every session); one with `paths:` is path-scoped.
 * Everything that cannot be read, classified or parsed is named, never silently skipped: a load that lost a file is
 * `unmeasured`, never a shorter clean one. Never throws.
 *
 * @module scripts/lib/path-rules
 */
import nodeFs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveAndClassify } from './sensitive-paths.mjs';

export const RULES_DIR = '.claude/rules';
export const LIMITS = Object.freeze({ files: 50, entries: 500, depth: 4, bytes: 64 * 1024, globs: 50, globChars: 200, globstars: 4 });
const MAX_NAMED = 10;

/** A repo-relative pattern (no NUL, leading `/` or `..` segment), short and with few globstars: the matcher backtracks. */
const badGlob = (g) => typeof g !== 'string' || g.length === 0 || g.length > LIMITS.globChars || g.includes('\0') || g.startsWith('/')
  || g.split(/[\\/]/).includes('..') || g.split('**').length - 1 > LIMITS.globstars;

/**
 * @param {string} text
 * @returns {{kind: 'unconditional', body: string, data: object}
 *   | {kind: 'scoped', body: string, paths: string[], data: object}
 *   | {kind: 'invalid', reason: string}}
 */
export function parseRuleFile(text) {
  const norm = String(text).replace(/\r\n/g, '\n').replace(/^﻿/, '');
  if (!/^---[ \t]*\n/.test(norm)) return { kind: 'unconditional', body: norm, data: {} };
  const m = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(norm);
  if (!m) return { kind: 'invalid', reason: 'frontmatter opened with --- but never closed' };
  let data;
  try {
    const parsed = parseYaml(m[1] ?? '');
    // An empty or comment-only header is an empty mapping; a written `null` or `~` is not one.
    data = parsed === null && (m[1] ?? '').replace(/#.*$/gm, '').trim() === '' ? {} : parsed;
  } catch (e) { return { kind: 'invalid', reason: `frontmatter is not valid YAML (${String(e.message).split('\n')[0]})` }; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { kind: 'invalid', reason: 'frontmatter is not a mapping' };
  const body = norm.slice(m[0].length);
  if (!Object.hasOwn(data, 'paths')) return { kind: 'unconditional', body, data };
  if (!Array.isArray(data.paths) || data.paths.length === 0 || data.paths.length > LIMITS.globs || data.paths.some(badGlob)) {
    return { kind: 'invalid', reason: '`paths` must be a short, non-empty list of repo-relative globs' };
  }
  return { kind: 'scoped', body, paths: [...data.paths], data };
}

/** Does anything exist at the repo root's `.claude` or rules path? A missing repo or a dangling link is not "no rules". */
function linkedAncestor(fs, repoRoot) {
  const probe = (p) => { try { fs.lstatSync(p); return true; } catch (e) { return e.code !== 'ENOENT'; } };
  if (!probe(repoRoot)) return true;
  if (probe(path.join(repoRoot, RULES_DIR))) return true;
  const claude = path.join(repoRoot, '.claude');
  try { return fs.lstatSync(claude).isSymbolicLink() && !fs.existsSync(claude); } catch (e) { return e.code !== 'ENOENT'; }
}

/** Read through one descriptor, only if it is still the file that was classified (a swap in between is refused). */
function readChecked(fs, abs, st) {
  const fd = fs.openSync(abs, 'r');
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev || now.size > LIMITS.bytes) throw Object.assign(new Error('changed while being read'), { code: 'ECHANGED' });
    // Bounded: a file that grows after the size check is refused, never materialised.
    const buf = Buffer.alloc(LIMITS.bytes + 1);
    let n = 0;
    for (let got = 1; got > 0 && n < buf.length; n += got) got = fs.readSync(fd, buf, n, buf.length - n, null);
    if (n > LIMITS.bytes) throw Object.assign(new Error('grew while being read'), { code: 'ECHANGED' });
    return buf.toString('utf8', 0, n);
  } finally { fs.closeSync(fd); }
}

/** Name at most 10 failures, then count the rest. */
export function describeProblems(problems) {
  const named = problems.slice(0, MAX_NAMED).map((p) => `${p.file}: ${p.reason}`);
  if (problems.length > MAX_NAMED) named.push(`… and ${problems.length - MAX_NAMED} more`);
  return named.join('; ');
}

/** Walk the rules directory within the bounds. Directory symlinks are never followed. */
function listRuleFiles(fs, repoRoot, problems) {
  const files = [];
  let entries = 0;
  /** Read at most the remaining allowance (plus one, to see it was exceeded), so a huge directory is never materialised. */
  const list = (dirRel) => {
    const dir = fs.opendirSync(path.join(repoRoot, dirRel));
    const out = [];
    try {
      for (let ent = dir.readSync(); ent !== null; ent = dir.readSync()) {
        out.push(ent);
        if (entries + out.length > LIMITS.entries) break;
      }
    } finally { dir.closeSync(); }
    return out.sort((a, b) => (a.name < b.name ? -1 : 1));
  };
  const walk = (dirRel, depth) => {
    for (const ent of list(dirRel)) {
      entries += 1;
      if (entries > LIMITS.entries) { problems.push({ file: RULES_DIR, reason: `more than ${LIMITS.entries} directory entries` }); return false; }
      const rel = `${dirRel}/${ent.name}`;
      if (ent.isSymbolicLink() && !ent.name.endsWith('.md')) {
        problems.push({ file: rel, reason: 'is a symlink (never followed)' });
      } else if (ent.isDirectory()) {
        if (depth >= LIMITS.depth) { problems.push({ file: rel, reason: `deeper than ${LIMITS.depth} levels` }); continue; }
        try { if (!walk(rel, depth + 1)) return false; } catch (e) { problems.push({ file: rel, reason: `cannot list (${e.code ?? e.message})` }); }
      } else if (ent.name.endsWith('.md')) {
        if (files.length >= LIMITS.files) { problems.push({ file: RULES_DIR, reason: `more than ${LIMITS.files} rule files` }); return false; }
        files.push(rel);
      }
    }
    return true;
  };
  walk(RULES_DIR, 1);
  return files;
}

/**
 * @param {{repoRoot: string, fs?: typeof nodeFs}} opts - `fs` is injectable for tests
 * @returns {{status: 'absent'|'measured'|'unmeasured', rules: {file: string, parsed: object}[], problems: {file: string, reason: string}[]}}
 */
export function loadPathRules({ repoRoot, fs = nodeFs }) {
  const problems = [];
  const rules = [];
  let root;
  let files;
  try {
    root = fs.realpathSync(repoRoot);
    // A linked `.claude` or rules dir would let a changed rule be read under an alias the change list does not name.
    const rulesDir = path.join(root, RULES_DIR);
    if (fs.realpathSync(rulesDir) !== rulesDir) {
      problems.push({ file: RULES_DIR, reason: 'is reached through a symlink' });
      return { status: 'unmeasured', rules, problems };
    }
    files = listRuleFiles(fs, root, problems);
  } catch (e) {
    // A dangling link is ENOENT too, and is not the same as having no rules.
    if (e.code === 'ENOENT' && !linkedAncestor(fs, repoRoot)) return { status: 'absent', rules, problems };
    problems.push({ file: RULES_DIR, reason: `cannot list (${e.code ?? e.message})` });
    return { status: 'unmeasured', rules, problems };
  }
  for (const file of files) {
    const fail = (reason) => problems.push({ file, reason });
    try {
      const abs = path.join(root, file);
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) { fail('is a symlink (a rule file must be a plain file)'); continue; }
      if (!st.isFile()) { fail('is not a regular file'); continue; }
      const verdict = resolveAndClassify(file, { repoRoot: root, fs });
      if (verdict.category === 'sensitive' || verdict.escapedRepo || verdict.resolutionFailed) { fail('refused by the sensitive-path classifier'); continue; }
      if (st.size > LIMITS.bytes) { fail(`larger than ${LIMITS.bytes} bytes`); continue; }
      const parsed = parseRuleFile(readChecked(fs, abs, st));
      if (parsed.kind === 'invalid') { fail(parsed.reason); continue; }
      rules.push({ file, parsed });
    } catch (e) {
      fail(`cannot read (${e.code ?? e.message})`);
    }
  }
  return { status: problems.length ? 'unmeasured' : 'measured', rules, problems };
}
