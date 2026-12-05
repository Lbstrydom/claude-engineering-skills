/**
 * @fileoverview When was each key of a baseline raised? Derived from the baseline's first-parent git history on the
 * destination branch — never from a date written into the file, and never from the clock.
 *
 * A raise event is a commit after which a key's ceiling is higher than before it, or present where it was absent
 * (a baseline created in that commit, root commits included, raises every key in it). Dated by the commit's committer
 * date: on a squash-merged main, the landing time. Plan: docs/plans/budget-second-crossing.md §2.2.
 * @module scripts/lib/budget-crossing/history
 */
import { readCeilings } from './config.mjs';
import { fileHistory, readBlobs, GitReadError } from './git.mjs';

/**
 * @param {import('./git.mjs').RunGit} run
 * @param {string} rev the destination tip
 * @param {{file: string, ceilings: string}} budget
 * @returns {Map<string, Array<{sha: string, date: string}>>} key → raise events, newest first
 * @throws {GitReadError} when the history or a historical version cannot be read or parsed
 */
export function raiseEvents(run, rev, budget) {
  const commits = fileHistory(run, rev, budget.file);
  const blobs = readBlobs(run, commits.flatMap((c) => [c.oldBlob, c.newBlob]));
  const parsed = new Map();
  const mapOf = (id, sha) => {
    if (!id) return {};
    if (!parsed.has(id)) {
      try {
        parsed.set(id, readCeilings(JSON.parse(blobs.get(id).toString('utf8')), budget.ceilings));
      } catch (e) {
        throw new GitReadError(`${budget.file} at ${sha.slice(0, 10)} cannot be read as a baseline (${e.message})`);
      }
    }
    return parsed.get(id);
  };
  const events = new Map();
  for (const c of commits) {
    if (!c.newBlob) continue;
    const before = mapOf(c.oldBlob, c.sha);
    const after = mapOf(c.newBlob, c.sha);
    for (const [key, value] of Object.entries(after)) {
      if (!Object.hasOwn(before, key) || value > before[key]) {
        if (!events.has(key)) events.set(key, []);
        events.get(key).push({ sha: c.sha, date: c.date });
      }
    }
  }
  return events;
}

/** Whole days from `fromIso` to `toIso` (may be negative). */
export function daysBetween(fromIso, toIso) {
  return (Date.parse(toIso) - Date.parse(fromIso)) / 86400000;
}

/**
 * The raise events that make this raise a second crossing: inside the window before `asOf`, or after it (a skewed or
 * rewritten date counts as inside). Day `windowDays` itself is outside.
 * @param {Array<{sha: string, date: string}>} events
 * @param {string} asOf ISO date
 * @param {number} windowDays
 */
export function eventsInWindow(events, asOf, windowDays) {
  return events.filter((e) => daysBetween(e.date, asOf) < windowDays);
}
