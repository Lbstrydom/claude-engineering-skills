/**
 * @fileoverview Reference liveness: do the repo paths, `npm run` aliases and memory-index
 * links that a note or an agent-context file names still exist?
 *
 * Sibling of `doc-citations.mjs` (which re-resolves pinned line CONTENT and keeps its own
 * verdict set); this module owns existence, and shares that module's budgeted git reader.
 * Contract: `docs/reference/reference-integrity.md` §Reference liveness.
 *
 * Fail-closed: `ok` means positively resolved; anything it could not check is
 * `unresolvable`, and a scan whose vocabulary or ignore stage failed is `complete: false`.
 *
 * @module scripts/lib/doc-ref-liveness
 */
import nodeFs from 'node:fs';
import path from 'node:path';
import { isExpectedAbsent } from './doc-ref-exclusions.mjs';
import { LIMITS, createGitReader, extractCitations, fencedRanges, scanDocuments } from './doc-citations.mjs';

export const REFERENCE_KINDS = Object.freeze(['pin', 'path', 'npm', 'index-link']);
/** Kinds whose staleness fails a gated run. Pins never gate. */
export const GATED_KINDS = Object.freeze(['path', 'npm', 'index-link']);
export const STALE_VERDICTS = Object.freeze(['renamed', 'deleted', 'never-tracked', 'escapes-repo', 'alias-missing', 'link-missing']);

/** A directory-qualified file token. Lookbehind keeps `a/b.md` inside a longer path or URL from matching. */
const PATH_RE = /(?<![\p{L}\p{N}_./-])(?:\.\/)?((?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.@-]*[\p{L}\p{N}_@-]\.[A-Za-z0-9]+)(?![\p{L}\p{N}_/*-])/gu;
/**
 * A whole inline-code span is a MARKED reference, so it may name what prose cannot safely: an
 * extensionless file or directory (`scripts/lib`), or a root-level file (`package.json`).
 */
const SPAN_RE = /`(?:\.\/)?((?:[\p{L}\p{N}_.@-]+\/)*[\p{L}\p{N}_.@-]*[\p{L}\p{N}_@-])(\/?)`/gu;
const NPM_RE = /npm run ([A-Za-z][\w:.-]*)(\*?)/g;
const LINK_RE = /\[[^\]]*\]\(([^)\s]+\.md)\)/g;
/** An index-link target must be a direct child of the memory dir. */
const BARE_NAME_RE = /^[\p{L}\p{N}_.-]+\.md$/u;
export const INDEX_NAME_RE = /^(MEMORY\.md|index-[\w.-]*\.md)$/;

/** Replace every pin's span with spaces so a pinned path is never also read as a plain path. */
function maskPins(lineText, pins) {
  let out = lineText;
  for (const p of pins) out = out.split(p.raw).join(' '.repeat(p.raw.length));
  return out;
}

/**
 * @param {string} text
 * @param {{vocabulary: Set<string>, kinds: string[], isIndex?: boolean, rootNames?: Set<string>}} opts
 * @returns {Array<{kind: string, ref: string, docLine: number}>}
 */
export function extractReferences(text, { vocabulary, kinds, isIndex = false, rootNames = new Set() }) {
  const fences = fencedRanges(text);
  const inFence = (i) => fences.some(([a, b]) => i >= a && i <= b);
  const pinsByLine = new Map();
  for (const c of extractCitations(text)) {
    if (c.kind === 'unpinned') continue;
    if (!pinsByLine.has(c.docLine)) pinsByLine.set(c.docLine, []);
    pinsByLine.get(c.docLine).push(c);
  }
  const out = [];
  text.split('\n').forEach((raw, idx) => {
    if (inFence(idx)) return;
    const line = maskPins(raw, pinsByLine.get(idx + 1) ?? []);
    const docLine = idx + 1;
    if (kinds.includes('path')) {
      const bare = new Set();
      for (const m of line.matchAll(PATH_RE)) {
        if (!vocabulary.has(m[1].split('/')[0])) continue;
        bare.add(m[1]);
        out.push({ kind: 'path', ref: m[1], docLine });
      }
      for (const m of line.matchAll(SPAN_RE)) {
        const ref = m[1];
        // A trailing slash marks a directory, so a single segment then answers to the vocabulary.
        const marked = ref.includes('/') || m[2] ? vocabulary.has(ref.split('/')[0]) : rootNames.has(ref);
        if (marked && !bare.has(ref)) out.push({ kind: 'path', ref, docLine });
      }
    }
    if (kinds.includes('npm')) {
      for (const m of line.matchAll(NPM_RE)) {
        const alias = m[1].replace(/[.]+$/, '');
        if (m[2] === '*' || /[:-]$/.test(alias)) continue; // a wildcard family, not one alias
        out.push({ kind: 'npm', ref: alias, docLine });
      }
    }
    if (isIndex && kinds.includes('index-link')) {
      for (const m of line.matchAll(LINK_RE)) {
        if (!/^[a-z]+:\/\//i.test(m[1])) out.push({ kind: 'index-link', ref: m[1], docLine });
      }
    }
  });
  return out;
}

/** Top-level directory names this repo has ever had: HEAD, the working tree, and history. */
function buildVocabulary(reader, repoRoot, fs) {
  const head = reader.headTopLevel();
  const hist = reader.removalHistory();
  if (!head.ok || !hist.ok) return { ok: false, names: new Set(), rootNames: new Set() };
  let entries;
  try { entries = fs.readdirSync(repoRoot, { withFileTypes: true }); } catch { return { ok: false, names: new Set(), rootNames: new Set() }; }
  const local = entries.filter((e) => e.isDirectory() && e.name !== '.git').map((e) => e.name);
  const ignored = reader.ignoredAmong(local.map((n) => `${n}/`));
  if (!ignored.ok) return { ok: false, names: new Set(), rootNames: new Set() };
  const names = new Set(head.names);
  for (const n of local) if (!ignored.ignored.has(`${n}/`)) names.add(n);
  const rootNames = new Set(head.names);
  for (const p of hist.removed.keys()) {
    if (p.includes('/')) names.add(p.split('/')[0]);
    else rootNames.add(p);
  }
  return { ok: true, names, rootNames };
}

/** Exists under the root; and if a symlink is on the way, its target stays inside the root. */
function probePath(repoRoot, rel, fs) {
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) return 'absent';
  let cur = repoRoot;
  for (const part of rel.split('/')) {
    cur = path.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur); } catch { return 'escapes'; }
    if (!st.isSymbolicLink()) continue;
    try {
      const back = path.relative(fs.realpathSync(repoRoot), fs.realpathSync(abs));
      return back.startsWith('..') || path.isAbsolute(back) ? 'escapes' : 'ok';
    } catch { return 'escapes'; }
  }
  return 'ok';
}

const badToken = (p) => p.includes('\0') || p.split('/').includes('..') || path.isAbsolute(p);

/** Resolve every `path` ref in one pass, so history and ignore cost a constant number of git calls. */
function resolvePaths(refs, { reader, repoRoot, fs }) {
  const verdicts = new Map();
  const absent = [];
  for (const p of new Set(refs)) {
    if (badToken(p)) { verdicts.set(p, { verdict: 'unresolvable', reason: 'bad-path' }); continue; }
    const probe = probePath(repoRoot, p, fs);
    if (probe === 'ok') verdicts.set(p, { verdict: 'ok' });
    else if (probe === 'escapes') verdicts.set(p, { verdict: 'escapes-repo' });
    else absent.push(p);
  }
  if (absent.length === 0) return { verdicts, ignoreFailed: false };
  const hist = reader.removalHistory();
  // Once per scan: a directory is gone when history removed files under it, newest removal first.
  const removedDirs = new Map();
  if (hist.ok) {
    for (const [file, rec] of hist.removed) {
      for (let i = file.lastIndexOf('/'); i > 0; i = file.lastIndexOf('/', i - 1)) {
        const dir = file.slice(0, i);
        if (!removedDirs.has(dir)) removedDirs.set(dir, rec);
      }
    }
  }
  const unknown = [];
  for (const p of absent) {
    if (isExpectedAbsent(p)) { verdicts.set(p, { verdict: 'ignored', reason: 'expected-absent' }); continue; }
    const rec = hist.ok ? hist.removed.get(p) : null;
    if (rec?.renamedTo) verdicts.set(p, { verdict: 'renamed', newPath: rec.renamedTo, sha: rec.sha });
    else if (rec) verdicts.set(p, { verdict: 'deleted', sha: rec.sha });
    else if (!hist.ok) verdicts.set(p, { verdict: 'unresolvable', reason: hist.reason });
    else {
      const under = removedDirs.get(p);
      if (under) verdicts.set(p, { verdict: 'deleted', sha: under.sha });
      else unknown.push(p);
    }
  }
  const ignored = reader.ignoredAmong(unknown);
  for (const p of unknown) {
    if (!ignored.ok) verdicts.set(p, { verdict: 'unresolvable', reason: ignored.reason });
    else verdicts.set(p, { verdict: ignored.ignored.has(p) ? 'ignored' : 'never-tracked' });
  }
  return { verdicts, ignoreFailed: !ignored.ok };
}

function readAliases(repoRoot, fs) {
  try {
    const scripts = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts;
    return scripts && typeof scripts === 'object' ? scripts : null;
  } catch { return null; }
}

/**
 * Scan already-read snapshots.
 *
 * @param {Array<{label: string, text: string}>} inputs
 * @param {{repoRoot: string, kinds: string[], memoryEntries?: Set<string>|null,
 *   inputErrors?: Array<{label: string, reason: string}>, limits?: object, fs?: typeof nodeFs,
 *   reader?: object}} opts
 */
export function scanReferences(inputs, {
  repoRoot, kinds, memoryEntries = null, inputErrors = [], limits = LIMITS, fs = nodeFs, reader = null,
}) {
  const git = reader ?? createGitReader({ repoRoot, limits });
  const summary = {
    documentsScanned: inputs.length,
    parsed: Object.fromEntries(REFERENCE_KINDS.map((k) => [k, 0])),
    ok: 0, moved: 0, drifted: 0, ignored: 0, renamed: 0, deleted: 0, 'never-tracked': 0,
    'escapes-repo': 0, 'alias-missing': 0, 'link-missing': 0, unresolvable: 0,
    stale: 0, unresolvedGated: 0, complete: inputErrors.length === 0, incomplete: [],
  };
  const findings = [];
  const incomplete = (stage) => {
    summary.complete = false;
    if (!summary.incomplete.includes(stage)) summary.incomplete.push(stage);
  };
  if (inputErrors.length) incomplete('inputs');

  if (kinds.includes('pin')) {
    const pins = scanDocuments([], { repoRoot, limits, inputs, reader: git });
    summary.parsed.pin = pins.summary.citationsParsed;
    for (const k of ['ok', 'moved', 'drifted', 'unresolvable']) summary[k] += pins.summary[k];
    findings.push(...pins.findings.map((f) => ({ ...f, kind: 'pin' })));
    // A pin VERDICT is report-only; a pin the budget never let us check is an unfinished scan.
    if (pins.findings.some((f) => String(f.reason).endsWith('-budget'))) incomplete('pin-budget');
  }

  const vocab = kinds.includes('path') ? buildVocabulary(git, repoRoot, fs) : { ok: true, names: new Set(), rootNames: new Set() };
  if (!vocab.ok) incomplete('vocabulary');
  const all = [];
  for (const i of inputs) {
    const refs = extractReferences(i.text, { vocabulary: vocab.names, rootNames: vocab.rootNames, kinds, isIndex: INDEX_NAME_RE.test(i.label) });
    all.push(...refs.map((r) => ({ ...r, document: i.label })));
  }

  const paths = resolvePaths(all.filter((r) => r.kind === 'path').map((r) => r.ref), { reader: git, repoRoot, fs });
  if (paths.ignoreFailed) incomplete('ignore');
  const aliases = kinds.includes('npm') ? readAliases(repoRoot, fs) : null;

  for (const r of all) {
    summary.parsed[r.kind]++;
    let out;
    if (r.kind === 'path') out = paths.verdicts.get(r.ref);
    else if (r.kind === 'npm') {
      if (!aliases) out = { verdict: 'unresolvable', reason: 'no-package-json' };
      else out = { verdict: Object.hasOwn(aliases, r.ref) ? 'ok' : 'alias-missing' };
    } else if (!BARE_NAME_RE.test(r.ref)) out = { verdict: 'link-missing', reason: 'outside-memory-dir' };
    else out = { verdict: memoryEntries?.has(r.ref) ? 'ok' : 'link-missing' };
    summary[out.verdict]++;
    if (STALE_VERDICTS.includes(out.verdict)) summary.stale++;
    if (out.verdict === 'unresolvable') summary.unresolvedGated++;
    if (out.verdict !== 'ok') findings.push({ document: r.document, docLine: r.docLine, kind: r.kind, ref: r.ref, ...out });
  }
  if (summary.unresolvedGated) incomplete('unresolvable');
  for (const e of inputErrors) findings.push({ document: e.label, kind: 'input', verdict: 'unresolvable', reason: e.reason });
  return { summary, findings };
}

/** References that count against non-vacuity: pins are report-only and never make a gate non-empty. */
export const gatedCount = (summary) => GATED_KINDS.reduce((n, k) => n + summary.parsed[k], 0);
