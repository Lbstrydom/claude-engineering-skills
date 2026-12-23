/**
 * @fileoverview The rule behind `arch:drift`'s red: a copy is red only when it is NEW.
 *
 * Pure, no I/O (docs/plans/drift-new-copies-rule.md section 2.1). It compares the
 * groups of identical functions in one snapshot with a committed list of the
 * copies a repo already knows about (`.audit-loop/duplicate-copies.json`).
 *
 * - A group QUALIFIES when at least {@link LARGE_COPY_MIN_FILES} production files hold a
 *   copy of {@link LARGE_COPY_MIN_LINES}+ lines, or at least {@link SMALL_COPY_MIN_FILES}
 *   production files hold a copy of any size.
 * - A qualifying group is OLD only when all its files sit inside ONE list entry.
 *   Files outside it are NEW, measured against the entry with the largest overlap.
 * - Moves are not detected (D2b): a renamed file is new, with a hint.
 *
 * @module scripts/lib/symbol-index/copy-baseline
 */
import { isTestFile, isDocExampleFile } from '../audit/path-classifiers.mjs';

/** A copy this long (lines) counts from the second production file. */
export const LARGE_COPY_MIN_LINES = 6;
/** Production files that make a group of large copies qualify. */
export const LARGE_COPY_MIN_FILES = 2;
/** Production files that make a group of copies of any size qualify. */
export const SMALL_COPY_MIN_FILES = 3;
/** The only list version this module reads or writes. */
export const COPIES_LIST_VERSION = 1;
/** Where the list lives, relative to the repo root. */
export const COPIES_LIST_PATH = '.audit-loop/duplicate-copies.json';

/** Production code only: test files and documentation examples never count. */
export function isCopyEligiblePath(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return false;
  return !isTestFile(filePath) && !isDocExampleFile(filePath);
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (xs) => [...new Set(xs)].sort(cmp);
const keyOf = (kind, name, file) => `${kind}\u0000${name}\u0000${file}`;
const groupKey = (c) => `${c.signatureHash}\u0000${c.kind}`;

function assertClusterRows(rows, label) {
  if (!Array.isArray(rows)) throw new TypeError(`${label}: expected an array of clusters`);
  for (const c of rows) {
    if (!c || typeof c.signatureHash !== 'string' || typeof c.kind !== 'string'
      || !Array.isArray(c.filePaths) || !Array.isArray(c.symbolNames)) {
      throw new TypeError(`${label}: a cluster row lacks signatureHash, kind, symbolNames or filePaths`);
    }
  }
}

/**
 * Join the two reads of section 2.2 and keep the groups that matter.
 *
 * `all` is the read at floor 0 (every group), `large` the read at floor 6. The second is
 * always a subset of the first, so a group is large when it still shows two production
 * files there. Joined on (signatureHash, kind).
 *
 * @param {Array<{signatureHash:string, kind:string, symbolNames:string[], filePaths:string[]}>} all
 * @param {Array<{signatureHash:string, kind:string, symbolNames:string[], filePaths:string[]}>} large
 * @returns {{qualifying: Array<{kind:string,name:string,files:string[],large:boolean}>,
 *            belowRule: Array<{kind:string,name:string,files:string[]}>}}
 * @throws {TypeError} on a row of the wrong shape (the caller reports a failed read)
 */
export function qualifyClusters(all, large) {
  assertClusterRows(all, 'all');
  assertClusterRows(large, 'large');
  const largeFiles = new Map();
  for (const c of large) largeFiles.set(groupKey(c), c.filePaths.filter(isCopyEligiblePath));
  const qualifying = [];
  const belowRule = [];
  for (const c of all) {
    const files = sortedUnique(c.filePaths.filter(isCopyEligiblePath));
    if (files.length < 2) continue;
    const names = sortedUnique(c.symbolNames);
    // `signatureHash` covers the name, so a group has exactly one. Anything else is a store this rule cannot read.
    if (names.length !== 1) throw new TypeError(`all: a ${c.kind} group in ${files[0]} has ${names.length} names; the hash covers the name, so it must have one`);
    const [name] = names;
    const isLarge = (largeFiles.get(groupKey(c))?.length ?? 0) >= LARGE_COPY_MIN_FILES;
    if (isLarge || files.length >= SMALL_COPY_MIN_FILES) qualifying.push({ kind: c.kind, name, files, large: isLarge });
    else belowRule.push({ kind: c.kind, name, files });
  }
  const order = (a, b) => cmp(a.kind, b.kind) || cmp(a.name, b.name) || cmp(a.files[0], b.files[0]);
  return { qualifying: qualifying.sort(order), belowRule: belowRule.sort(order) };
}

/**
 * Read the recorded list. An unreadable list is neither empty nor absent.
 * @param {string} text
 * @returns {{ok: true, list: {schemaVersion: number, copies: Array<{kind:string,name:string,files:string[]}>}}
 *          | {ok: false, reason: string}}
 */
export function parseCopiesList(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, reason: `not valid JSON (${err.message})` };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'the top level must be an object' };
  if (raw.schemaVersion !== COPIES_LIST_VERSION) {
    return { ok: false, reason: `unknown schemaVersion ${JSON.stringify(raw.schemaVersion)} (this tool reads ${COPIES_LIST_VERSION})` };
  }
  const extra = Object.keys(raw).filter((k) => k !== 'schemaVersion' && k !== 'copies');
  if (extra.length > 0) return { ok: false, reason: `unknown top-level key ${JSON.stringify(extra[0])}` };
  if (!Array.isArray(raw.copies)) return { ok: false, reason: '"copies" must be an array' };
  const seenFile = new Map();
  const copies = [];
  for (const [i, e] of raw.copies.entries()) {
    const at = `copies[${i}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return { ok: false, reason: `${at} must be an object` };
    const bad = Object.keys(e).filter((k) => k !== 'kind' && k !== 'name' && k !== 'files');
    if (bad.length > 0) return { ok: false, reason: `${at} has unknown key ${JSON.stringify(bad[0])}` };
    if (typeof e.kind !== 'string' || e.kind === '') return { ok: false, reason: `${at}.kind must be a non-empty string` };
    if (typeof e.name !== 'string' || e.name === '') return { ok: false, reason: `${at}.name must be a non-empty string` };
    if (!Array.isArray(e.files) || e.files.length < 2 || e.files.some((f) => typeof f !== 'string' || f === '')) {
      return { ok: false, reason: `${at}.files must list at least two non-empty paths` };
    }
    if (e.files.some((f) => f.includes('\\'))) return { ok: false, reason: `${at}.files must use forward slashes` };
    const files = sortedUnique(e.files);
    if (files.length !== e.files.length) return { ok: false, reason: `${at}.files repeats a path` };
    for (const f of files) {
      const k = keyOf(e.kind, e.name, f);
      if (seenFile.has(k)) {
        return { ok: false, reason: `${at} and copies[${seenFile.get(k)}] are the same ${e.kind} "${e.name}" and share ${f}` };
      }
      seenFile.set(k, i);
    }
    copies.push({ kind: e.kind, name: e.name, files });
  }
  return { ok: true, list: { schemaVersion: COPIES_LIST_VERSION, copies } };
}

/**
 * Compare the qualifying groups with the list.
 *
 * @param {object} args
 * @param {{qualifying: Array, belowRule: Array}} args.clusters  result of {@link qualifyClusters}
 * @param {{copies: Array<{kind:string,name:string,files:string[]}>}} args.list
 * @param {(file: string) => boolean} [args.fileExists]  does the file exist at the snapshot's commit; only asked for the entry of a new copy
 * @returns {{
 *   new: Array<{kind:string,name:string,files:string[],newFiles:string[],entryFiles:string[],possibleRenames:string[]}>,
 *   gone: Array<{kind:string,name:string,files:string[],entryFiles:string[]}>,
 *   belowRule: Array<{kind:string,name:string,files:string[]}>,
 *   listed: number,
 *   qualifying: Array<{kind:string,name:string,files:string[]}>,
 * }}
 */
export function assessCopies({ clusters, list, fileExists = () => true }) {
  const lookup = new Map(); // kind+name+file -> entry index
  list.copies.forEach((e, i) => { for (const f of e.files) lookup.set(keyOf(e.kind, e.name, f), i); });

  const found = [];
  for (const g of clusters.qualifying) {
    const overlap = new Map(); // entry index -> files of the group inside it
    for (const f of g.files) {
      const idx = lookup.get(keyOf(g.kind, g.name, f));
      if (idx !== undefined) overlap.set(idx, (overlap.get(idx) ?? 0) + 1);
    }
    // Largest overlap wins; a tie goes to the entry whose first file sorts first (wording only).
    let best = null;
    for (const [idx, n] of overlap) {
      if (best === null || n > best.n || (n === best.n && cmp(list.copies[idx].files[0], list.copies[best.idx].files[0]) < 0)) best = { idx, n };
    }
    const entry = best === null ? null : list.copies[best.idx];
    const inEntry = new Set(entry?.files ?? []);
    const inGroup = new Set(g.files);
    const newFiles = g.files.filter((f) => !inEntry.has(f));
    if (newFiles.length === 0) continue;
    const possibleRenames = entry ? entry.files.filter((f) => !inGroup.has(f) && !fileExists(f)) : [];
    found.push({ kind: g.kind, name: g.name, files: g.files, newFiles, entryFiles: entry?.files ?? [], possibleRenames });
  }

  const present = new Set();
  for (const g of clusters.qualifying) for (const f of g.files) present.add(keyOf(g.kind, g.name, f));
  const gone = [];
  for (const e of list.copies) {
    const missing = e.files.filter((f) => !present.has(keyOf(e.kind, e.name, f)));
    if (missing.length > 0) gone.push({ kind: e.kind, name: e.name, files: missing, entryFiles: e.files });
  }

  return {
    new: found,
    gone,
    belowRule: clusters.belowRule,
    listed: list.copies.length,
    qualifying: clusters.qualifying.map(({ kind, name, files }) => ({ kind, name, files })),
  };
}

/**
 * The list `--update-copies-list` would write. The tool only ever SHRINKS a list (D5):
 * with no list it records the current state; with one it drops files and entries that are
 * gone, and refuses while any copy is new.
 *
 * @param {ReturnType<typeof assessCopies>} assessment  for an existing list; ignored when `list` is null
 * @param {{copies: Array}|null} list  null = no list exists yet (first run)
 * @param {{qualifying: Array}} [clusters]  required when `list` is null
 * @returns {{ok: true, list: {schemaVersion: number, copies: Array}} | {ok: false, reason: 'new-copies', new: Array}}
 */
export function nextCopiesList(assessment, list, clusters) {
  if (list === null) {
    const copies = clusters.qualifying.map(({ kind, name, files }) => ({ kind, name, files: [...files] }));
    return { ok: true, list: { schemaVersion: COPIES_LIST_VERSION, copies } };
  }
  if (assessment.new.length > 0) return { ok: false, reason: 'new-copies', new: assessment.new };
  const goneBy = new Map(assessment.gone.map((g) => [keyOf(g.kind, g.name, g.entryFiles[0]), new Set(g.files)]));
  const copies = [];
  for (const e of list.copies) {
    const gone = goneBy.get(keyOf(e.kind, e.name, e.files[0]));
    if (!gone) { copies.push({ kind: e.kind, name: e.name, files: [...e.files] }); continue; }
    const kept = e.files.filter((f) => !gone.has(f));
    if (kept.length < 2) continue;
    copies.push({ kind: e.kind, name: e.name, files: kept });
  }
  return { ok: true, list: { schemaVersion: COPIES_LIST_VERSION, copies } };
}

/** Deterministic bytes: sorted, forward slashes, LF, no dates or commit ids. */
export function serializeCopiesList(list) {
  const copies = list.copies
    .map((e) => ({ kind: e.kind, name: e.name, files: sortedUnique(e.files) }))
    .sort((a, b) => cmp(a.kind, b.kind) || cmp(a.name, b.name) || cmp(a.files[0], b.files[0]));
  return `${JSON.stringify({ schemaVersion: list.schemaVersion, copies }, null, 2)}\n`;
}
