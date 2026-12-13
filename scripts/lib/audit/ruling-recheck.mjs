/**
 * @fileoverview Re-check a past ruling against the code as it is now, before
 * R2+ suppression relies on it.
 *
 * Deterministic and bounded: one read per file, no model call, no subprocess.
 * It answers only "is the code the ruling cites still there". `yes` therefore
 * means `anchors-present`, never "the ruling is correct"; the only verdict that
 * unsuppresses is `no` (the ruling's subject is gone).
 * Design: docs/plans/plan-living-record-and-ruling-recheck.md §2.2.
 */

import fs from 'node:fs';
import path from 'node:path';

import { safeReadFile } from '../audit-scope.mjs';
import { normalizePath } from '../file-io.mjs';
import { listRepoFiles } from '../repo-inventory.mjs';

export const DEFAULT_BUDGET = Object.freeze({
  maxAnchors: 400,
  maxFiles: 5000,
  maxBytes: 32 * 1024 * 1024,
  maxScanWork: 2e9,
});

const MAX_ANCHORS_PER_RULING = 8;
/** A ruling's reason is a few sentences; this bounds the extraction work. */
const MAX_REASON_CHARS = 4000;

/** Upper-case and product words that look like identifiers but name no code. */
const STOPWORDS = new Set([
  'HIGH', 'MEDIUM', 'TODO', 'JSON', 'NONE', 'TRUE', 'FALSE', 'NULL', 'PASS', 'FAIL', 'GEMINI', 'SYSTEM',
  'HTTP', 'HTTPS', 'UUID', 'MUST', 'NEVER', 'ALWAYS', 'NOTE', 'ONLY', 'THIS', 'THAT', 'WHEN', 'THEN',
  'JavaScript', 'TypeScript', 'PostgreSQL', 'GitHub', 'CommonJS', 'OpenAI', 'DeepSeek',
]);

/** Extensions whose content cannot hold a code anchor; never read, never "unprovable". */
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tgz|7z|rar|woff2?|ttf|eot|otf|mp[34]|webm|mov|wasm|exe|dll|so|bin|sqlite|db)$/i;

const PATH_EXT = 'mjs|cjs|js|jsx|ts|tsx|vue|py|sql|json|md|yml|yaml|sh|ps1|toml|html|css|go|rs|java|cs';

// Order matters: earlier patterns claim their span, so `foo()` is not re-read as `foo`.
const PATTERNS = [
  { re: /`([^`\n]{2,120})`/g, kind: 'code', backticked: true },
  { re: new RegExp(`((?:[\\w.-]+/)*[\\w.-]+\\.(?:${PATH_EXT}))\\b`, 'g'), kind: 'code', path: true },
  { re: /\b([A-Za-z_$][\w$]*)\(\)/g, kind: 'code' },
  { re: /\b([a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9_]{3,})\b/g, kind: 'heuristic' },
];

const PATH_RE = new RegExp(`^(?:[\\w.-]+/)*[\\w.-]+\\.(?:${PATH_EXT})$`);

/** Reduce a backticked span to the thing it names, or null when it is prose. */
function anchorFromSpan(span) {
  const s = span.trim().replace(/:\d+(?:-\d+)?$/, '');
  if (/\s/.test(s)) return null;
  const call = /^([A-Za-z_$][\w$.]*)\(/.exec(s);
  return call ? call[1] : s;
}

/**
 * Up to eight unique anchors, in order of first appearance.
 * @param {string} text
 * @returns {Array<{text: string, kind: 'code'|'heuristic', isPath: boolean}>}
 */
export function extractRulingAnchors(text) {
  const source = String(text || '').slice(0, MAX_REASON_CHARS);
  const claimed = [];
  const found = [];
  for (const { re, kind, backticked, path: isPathPattern } of PATTERNS) {
    for (const m of source.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (claimed.some(([a, b]) => start < b && end > a)) continue;
      claimed.push([start, end]);
      const value = backticked ? anchorFromSpan(m[1]) : m[1];
      if (!value || value.length < 3 || STOPWORDS.has(value)) continue;
      const isPath = isPathPattern || PATH_RE.test(value);
      found.push({ start, anchor: { text: value, kind, isPath } });
    }
  }
  const seen = new Set();
  return found
    .sort((a, b) => a.start - b.start)
    .map((f) => f.anchor)
    .filter((a) => !seen.has(a.text) && seen.add(a.text))
    .slice(0, MAX_ANCHORS_PER_RULING);
}

/** The stated reason for a ruling; an open finding with none is located by its own text. */
function reasonOf(entry) {
  return entry?.rulingRationale || entry?.disproof || entry?.deferredRationale
    || (isOpenFinding(entry) ? entry.detailSnapshot : '') || '';
}

/** An accepted finding still awaiting its fix verdict. */
function isOpenFinding(e) {
  return (e?.source || 'session') === 'session'
    && (e?.adjudicationOutcome === 'accepted' || e?.adjudicationOutcome === 'severity_adjusted');
}

/** Two stores can share a topicId, so the reason and cited files are part of the key. */
const verdictKey = (e) => JSON.stringify([e.topicId, reasonOf(e), e.affectedFiles ?? []]);

const uncertain = (evidence, anchors = []) => ({ survives: 'uncertain', evidence, anchors });

/**
 * @param {object} entry ledger entry
 * @param {{affected: (entry: object) => Array<string|Error|null>,
 *          hasPath: (anchor: string) => boolean,
 *          locate: (anchor: string) => string[]|'unknown',
 *          renamed: (path: string) => string[]}} snapshot
 *   `affected` returns the content of each affected file that exists (an Error
 *   when it could not be read); `locate` names files elsewhere holding the anchor.
 * @returns {{survives: 'yes'|'no'|'uncertain', evidence: string, anchors: string[]}}
 */
export function recheckRuling(entry, snapshot) {
  const anchors = extractRulingAnchors(reasonOf(entry));
  const names = anchors.map((a) => a.text);
  const contents = snapshot.affected(entry);
  if (contents.some((c) => c instanceof Error)) return uncertain('recheck incomplete: a cited file could not be read', names);
  if (anchors.length === 0) return uncertain('ruling cites no checkable anchor');

  const missing = anchors.filter((a) => (a.isPath ? !snapshot.hasPath(a.text) : !contents.some((c) => c && snapshot.holds(c, a.text))));
  if (missing.length === 0) return { survives: 'yes', evidence: 'anchors-present', anchors: names };

  const located = missing.map((a) => ({ a, at: a.isPath ? snapshot.renamed(a.text) : snapshot.locate(a.text) }));
  if (located.some((l) => l.at === 'unknown')) return uncertain('recheck incomplete: the search did not cover the snapshot', names);
  const moved = located.find((l) => l.at.length > 0);
  const allGone = missing.length === anchors.length && located.every((l) => l.at.length === 0);
  if (allGone && (anchors.length >= 2 || anchors[0].kind === 'code')) {
    return { survives: 'no', evidence: `subject gone: ${names.join(', ')}`, anchors: names };
  }
  if (moved) return uncertain(`moved: ${moved.a.text} -> ${moved.at[0]}`, names);
  return uncertain(`partly present: ${missing.map((a) => a.text).join(', ')} not found`, names);
}

/** Entries suppression can match against, mirroring suppressReRaises' own filter. */
function suppressible(entry) {
  if ((entry.source || 'session') === 'debt') return !entry.escalated;
  return entry.adjudicationOutcome === 'dismissed'
    || entry.remediationState === 'fixed' || entry.remediationState === 'verified';
}

/** Map a ledger's `affectedFiles` spelling onto the inventory's. */
function inventoryIndex(files) {
  const exact = new Set(files);
  const byKey = new Map();
  for (const f of files) {
    const k = f.toLowerCase();
    byKey.set(k, byKey.has(k) ? null : f); // two files differing only in case: neither is a guess
  }
  return (p) => {
    const spelled = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
    if (exact.has(spelled)) return spelled;
    const key = normalizePath(p).toLowerCase();
    if (byKey.has(key)) return byKey.get(key);
    // Only a bare file name may match by suffix: `src/auth.js` is not `fixtures/src/auth.js`.
    if (key.includes('/')) return null;
    const suffix = `/${key}`;
    const named = [...byKey].filter(([k]) => k.endsWith(suffix));
    return named.length === 1 ? named[0][1] : null; // several files of that name: do not guess
  };
}

/** One read per file for the round, charged against the shared budgets. */
function budgetedReader({ readFile, sizeOf, budget, stats }) {
  const memo = new Map();
  return (file) => {
    if (memo.has(file)) return memo.get(file);
    let value;
    try {
      const size = sizeOf(file);
      if (size === null) value = new Error('unreadable');
      else if (stats.attempts >= budget.maxFiles || stats.bytes + size > budget.maxBytes) {
        stats.budgetSpent = true;
        value = new Error('recheck budget spent');
      } else {
        stats.attempts += 1;
        const content = readFile(file);
        if (content === null || content === undefined) value = new Error('unreadable');
        else { stats.filesScanned += 1; stats.bytes += size; value = content; }
      }
    } catch (err) {
      value = err;
    }
    memo.set(file, value);
    return value;
  };
}

/** Scan the inventory once for every anchor the cited files do not contain. */
function searchElsewhere({ pending, files, read, budget, stats }) {
  const hits = new Map([...pending].map((a) => [a, []]));
  let work = 0;
  let complete = true;
  for (const file of files) {
    if (pending.size === 0) break;
    if (BINARY_EXT.test(file)) continue;
    const content = read(file);
    if (content instanceof Error) { complete = false; if (stats.budgetSpent) break; continue; }
    for (const anchor of pending) {
      work += content.length;
      if (work > budget.maxScanWork) break;
      if (content.includes(anchor)) { hits.get(anchor).push(file); pending.delete(anchor); }
    }
    if (work > budget.maxScanWork) { stats.budgetSpent = true; complete = false; break; }
  }
  // Found anchors are facts; absence is only established by a complete scan.
  return (anchor) => {
    const at = hits.get(anchor);
    if (at?.length) return at;
    return at && complete ? [] : 'unknown';
  };
}

/**
 * Decide every suppressible ruling once, from one snapshot, before any prompt is
 * built, so the prompt's stale set and suppression agree.
 *
 * @param {object} args
 * @param {{entries: object[]}} args.ledger
 * @param {{files: string[], complete?: boolean}} args.inventory `listRepoFiles()`'s result
 * @param {(file: string) => string|null} args.readFile what the auditor reads
 * @param {(file: string) => number|null} args.sizeOf
 * @param {object} [args.budget]
 * @returns {{recheck: ((entry: object) => object|null)|null, staleTopicIds: Set<string>, stats: object|null}}
 */
export function prepareRulingRecheck({ ledger, inventory, readFile, sizeOf, budget = DEFAULT_BUDGET, env = process.env }) {
  if (env.AUDIT_RULING_RECHECK === 'off') return { recheck: null, staleTopicIds: new Set(), stats: null };
  const started = Date.now();
  const entries = (ledger?.entries || []).filter((e) => e?.topicId && (suppressible(e) || isOpenFinding(e)));
  const stats = { entries: entries.length, yes: 0, no: 0, uncertain: 0, anchors: 0, filesScanned: 0, attempts: 0, bytes: 0, ms: 0, budgetSpent: false };
  const resolve = inventoryIndex(inventory.files);
  const read = budgetedReader({ readFile, sizeOf, budget, stats });
  const contentsOf = (entry) => (entry.affectedFiles || []).map(resolve).filter(Boolean).map(read);

  // One substring test per (content, anchor), however many rulings share them.
  const seen = new Map();
  const holds = (content, anchor) => {
    let byAnchor = seen.get(content);
    if (!byAnchor) seen.set(content, byAnchor = new Map());
    if (!byAnchor.has(anchor)) byAnchor.set(anchor, content.includes(anchor));
    return byAnchor.get(anchor);
  };
  // Collect the anchors no cited file holds, up to the round's anchor cap.
  const all = new Set();
  const pending = new Set();
  const capped = new Set();
  for (const e of entries) {
    const anchors = extractRulingAnchors(reasonOf(e)).filter((a) => !a.isPath);
    const contents = contentsOf(e).filter((c) => typeof c === 'string');
    for (const a of anchors) {
      if (!all.has(a.text) && all.size >= budget.maxAnchors) { capped.add(e.topicId); stats.budgetSpent = true; continue; }
      all.add(a.text);
      if (!contents.some((c) => holds(c, a.text))) pending.add(a.text);
    }
  }
  stats.anchors = all.size;
  const locate = inventory.complete === false
    ? () => 'unknown'
    : searchElsewhere({ pending, files: inventory.files, read, budget, stats });

  const renamed = (p) => {
    const base = `/${p.toLowerCase().split('/').pop()}`;
    return inventory.files.filter((f) => `/${f.toLowerCase()}`.endsWith(base));
  };
  const snapshot = { affected: contentsOf, holds, hasPath: (p) => resolve(p) !== null, locate, renamed };
  const verdicts = new Map();
  for (const e of entries) {
    let verdict;
    if (inventory.complete === false) verdict = uncertain('recheck incomplete: the repository inventory is partial');
    else if (capped.has(e.topicId)) verdict = uncertain('recheck budget spent');
    else verdict = recheckRuling(e, snapshot);
    stats[verdict.survives] += 1;
    verdicts.set(verdictKey(e), verdict);
  }
  stats.ms = Date.now() - started;
  return {
    recheck: (entry) => (entry?.topicId ? verdicts.get(verdictKey(entry)) ?? null : null),
    staleTopicIds: new Set(entries.filter((e) => e.adjudicationOutcome === 'dismissed' && verdicts.get(verdictKey(e))?.survives === 'no').map((e) => e.topicId)),
    stats,
  };
}

/** One stderr line for the R2+ banner. */
export function formatRecheckBanner(stats) {
  if (!stats) return 'Ruling re-check: off';
  return `Ruling re-check: ${stats.yes} yes / ${stats.uncertain} uncertain / ${stats.no} no `
    + `(${stats.filesScanned} files, ${stats.ms}ms${stats.budgetSpent ? ', budget spent' : ''})`;
}

/**
 * The audit pipeline's entry point: the same reader the auditor reads through,
 * over the canonical inventory. Debt entries are suppressible too.
 * @param {object|null} ledger session ledger
 * @param {object[]} [debtEntries]
 */
export function prepareAuditRecheck(ledger, debtEntries = []) {
  if (!ledger && debtEntries.length === 0) return { recheck: null, staleTopicIds: new Set(), stats: null };
  const cwd = process.cwd();
  const result = prepareRulingRecheck({
    ledger: { entries: [...(ledger?.entries ?? []), ...debtEntries] },
    inventory: listRepoFiles(),
    readFile: (f) => safeReadFile(f, cwd)?.content ?? null,
    sizeOf: (f) => { try { return fs.statSync(path.resolve(cwd, f)).size; } catch { return null; } },
  });
  process.stderr.write(`  [R2+] ${formatRecheckBanner(result.stats)}\n`);
  return result;
}
