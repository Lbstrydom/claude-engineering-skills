/**
 * @fileoverview The five living sections every `/plan` plan carries, and the pure
 * readers/writers over them. One owner for the list and the parsing, so `/plan`,
 * `/cycle`, `/audit-plan` and `plan-record.mjs` cannot disagree about a heading.
 *
 * Pure: markdown in, data or markdown out. No fs, no git.
 *
 * @module scripts/lib/plan-living-sections
 */
import { makeFenceTracker } from './markdown-fence-tracker.mjs';

// One table: a section is added here and nowhere else.
const PLACEHOLDER = Object.freeze({
  'Progress': '- [ ] (YYYY-MM-DD HH:MM) First step.\n\n**Stopping point**: not started.',
  'Surprises & Discoveries': '_None yet. Each entry carries an evidence snippet (command and output, or a pinned `file:line`)._',
  'Decision Log': '_None yet. Shape: `D1 — the choice. Rejected: what and why.`_',
  'Outcomes & Retrospective': '_Empty until the first stopping point._',
  'Idempotence and Recovery': '_How to re-run each step safely, and how to resume from this file alone._',
});

export const LIVING_SECTIONS = Object.freeze(Object.keys(PLACEHOLDER));

/**
 * The `## ` headings of a document, outside fenced code.
 * @param {string[]} lines
 * @returns {Array<{index: number, title: string}>}
 */
function h2Headings(lines) {
  const track = makeFenceTracker();
  const out = [];
  lines.forEach((line, index) => {
    if (track(line)) return;
    const m = /^## +(.+?)\s*$/.exec(line);
    if (m) out.push({ index, title: m[1] });
  });
  return out;
}

const splitLines = (md) => String(md).split(/\r?\n/);

/** Lines that are not inside (or delimiting) a fenced code block. */
function proseLines(lines) {
  const track = makeFenceTracker();
  return lines.map((line) => (track(line) ? null : line));
}

/** True when the document ends inside a fence that never closed. */
function endsInsideFence(lines) {
  const track = makeFenceTracker();
  for (const line of lines) track(line);
  return track.isOpen();
}

/**
 * @param {string} md
 * @returns {{present: string[], missing: string[]}}
 */
export function findLivingSections(md) {
  const titles = new Set(h2Headings(splitLines(md)).map((h) => h.title));
  return {
    present: LIVING_SECTIONS.filter((s) => titles.has(s)),
    missing: LIVING_SECTIONS.filter((s) => !titles.has(s)),
  };
}

/**
 * Insert only the missing living sections. Each goes after the block of the
 * nearest earlier living section already present, else before the first `## `
 * heading (else at the end). Existing text is never rewritten, and a second call
 * returns its input unchanged.
 * @param {string} md
 * @returns {string}
 * @throws {Error} when the document ends inside an unterminated code fence: an
 *   appended heading would be code, so the next run would add it again.
 */
export function scaffoldLivingSections(md) {
  const { missing } = findLivingSections(md);
  if (missing.length === 0) return String(md);
  const eol = String(md).includes('\r\n') ? '\r\n' : '\n';
  const lines = splitLines(md);
  if (endsInsideFence(lines)) throw new Error('the plan ends inside an unterminated code fence; close it first');
  for (const section of missing) {
    const headings = h2Headings(lines);
    const before = LIVING_SECTIONS.slice(0, LIVING_SECTIONS.indexOf(section)).reverse();
    const anchor = before.map((s) => headings.find((h) => h.title === s)).find(Boolean);
    let at;
    if (anchor) {
      const next = headings.find((h) => h.index > anchor.index);
      at = next ? next.index : lines.length;
    } else {
      at = headings[0]?.index ?? lines.length;
    }
    const block = [`## ${section}`, '', ...PLACEHOLDER[section].split('\n'), ''];
    const lead = at > 0 && lines[at - 1].trim() !== '' ? [''] : [];
    lines.splice(at, 0, ...lead, ...block);
  }
  return lines.join(eol);
}

/** The lines of one living section (heading excluded), or [] when absent. */
function sectionBody(md, title) {
  const lines = splitLines(md);
  const headings = h2Headings(lines);
  const start = headings.find((h) => h.title === title);
  if (!start) return [];
  const next = headings.find((h) => h.index > start.index);
  return lines.slice(start.index + 1, next ? next.index : lines.length);
}

/**
 * The Progress checklist and the LAST `**Stopping point**:` paragraph in it.
 * @param {string} md
 * @returns {{done: string[], open: string[], stoppingPoint: string|null}}
 */
export function summariseProgress(md) {
  const body = proseLines(sectionBody(md, 'Progress')).map((l) => l ?? '');
  const done = [];
  const open = [];
  let last = -1;
  body.forEach((line, i) => {
    const box = /^\s*- \[( |x|X)\]\s+(.*)$/.exec(line);
    if (box) (box[1] === ' ' ? open : done).push(box[2].trim());
    else if (/^\*\*Stopping point\*\*:/.test(line)) last = i;
  });
  if (last < 0) return { done, open, stoppingPoint: null };
  // Only the LAST one counts, read with its wrapped continuation lines.
  const parts = [body[last].replace(/^\*\*Stopping point\*\*:/, '').trim()];
  // A wrapped paragraph ends at a blank line or the start of any other block.
  const startsBlock = /^\s*(?:$|[-*+] |\d+[.)] |#|>|\||```|~~~)/;
  for (let j = last + 1; j < body.length && !startsBlock.test(body[j]); j++) {
    parts.push(body[j].trim());
  }
  return { done, open, stoppingPoint: parts.join(' ').trim() };
}

/**
 * The fields a stopping-point line carries when `/cycle` wrote it:
 * `Cluster <ID> gate-clear at <SHA>; next: Cluster <ID>` (or `next: close-out`
 * after the last cluster).
 * @param {string|null} stoppingPoint
 * @returns {{clusterSha: string|null, clusterId: string|null, nextCluster: string|null}}
 */
export function parseStoppingPoint(stoppingPoint) {
  const text = String(stoppingPoint || '');
  const cleared = /Cluster\s+([A-Za-z0-9]+)\s+gate-clear at\s+`?([0-9a-f]{7,40})(?![0-9a-f])`?/i.exec(text);
  const next = /next:\s*(?:Cluster\s+([A-Za-z0-9]+)|(close-out))/i.exec(text);
  return {
    clusterId: cleared?.[1] ?? null,
    clusterSha: cleared?.[2]?.toLowerCase() ?? null,
    nextCluster: next?.[1] ?? next?.[2]?.toLowerCase() ?? null,
  };
}
