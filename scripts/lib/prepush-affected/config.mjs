/**
 * @fileoverview The consumer-owned declaration for affected-only pre-push tests: `.audit-loop/prepush-tests.json`.
 * Parsed strictly: an unknown key, a wrong type or an unknown version is an error (exit 2 at the CLI), never a pass and
 * never a silent default. Plan: docs/plans/prepush-affected-tests.md.
 *
 * @module scripts/lib/prepush-affected/config
 */

export const CONFIG_PATH = '.audit-loop/prepush-tests.json';
export const SUPPORTED_RUNNERS = Object.freeze(['vitest']);

const KEYS = Object.freeze(['version', 'ciSameHost', 'runner', 'filters', 'vitestArgs', 'lintScript', 'forceFullOn', 'defaultBranches',
  'alwaysRun', 'mentionScan', 'budgetSeconds']);

/**
 * Flags the CLI owns. A consumer passing one through `vitestArgs` would change selection, reporting or the run's meaning
 * behind the CLI's back (e.g. `--passWithNoTests` would let a run that executed nothing exit 0).
 */
export const REFUSED_VITEST_FLAGS = Object.freeze(['--changed', '--related', '--watch', '-w', '--run', '--json', '--filesOnly',
  '--passWithNoTests', '--reporter', '--outputFile', '--sinceLastRun', '--dir', '--root', '-r',
  // A run that rewrites snapshots can make a failing test pass and dirty the checkout it claims to have verified.
  '--update', '-u']);

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * A `vitestArgs` entry is refused when it is (or starts as) a CLI-owned flag, or is positional (a file or filter belongs
 * in `filters`, where every invocation sees it).
 * @param {string} arg
 * @returns {string|null} the reason, or null when allowed
 */
export function refusedVitestArg(arg) {
  const flag = arg.split('=')[0];
  if (REFUSED_VITEST_FLAGS.some((f) => flag === f || flag.startsWith(`${f}.`))) return `${flag} is set by the CLI`;
  return null;
}

/**
 * @param {string} text the file's contents
 * @returns {{ok: true, config: {version: 1, ciSameHost: boolean, runner: string, filters: string[], vitestArgs: string[],
 *   lintScript: string|null, forceFullOn: string[], defaultBranches: string[]}} | {ok: false, reason: string}}
 */
export function parsePrepushTestsConfig(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, reason: `not valid JSON (${e.message})` }; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'must be a JSON object' };
  for (const k of Object.keys(raw)) if (!KEYS.includes(k)) return { ok: false, reason: `unknown key ${JSON.stringify(k)}` };
  if (raw.version !== 1) return { ok: false, reason: `version must be 1 (got ${JSON.stringify(raw.version)})` };
  if (typeof raw.ciSameHost !== 'boolean') return { ok: false, reason: 'ciSameHost must be true or false' };
  const runner = own(raw, 'runner') ? raw.runner : 'vitest';
  if (typeof runner !== 'string' || !SUPPORTED_RUNNERS.includes(runner)) {
    return { ok: false, reason: `unsupported runner ${JSON.stringify(runner)} (supported: ${SUPPORTED_RUNNERS.join(', ')}); there is no full suite this CLI can run for it` };
  }
  const arrays = {};
  if (own(raw, 'mentionScan') && typeof raw.mentionScan !== 'boolean') return { ok: false, reason: 'mentionScan must be true or false' };
  const mentionScan = raw.mentionScan === true;
  let budgetSeconds = null;
  if (own(raw, 'budgetSeconds') && raw.budgetSeconds !== null) {
    if (!Number.isInteger(raw.budgetSeconds) || raw.budgetSeconds < 1 || raw.budgetSeconds > 7200) return { ok: false, reason: 'budgetSeconds must be an integer from 1 to 7200' };
    budgetSeconds = raw.budgetSeconds;
  }
  for (const k of ['filters', 'vitestArgs', 'forceFullOn', 'defaultBranches', 'alwaysRun']) {
    const v = own(raw, k) ? raw[k] : (k === 'defaultBranches' ? ['main'] : []);
    if (!isStringArray(v) && !(Array.isArray(v) && v.length === 0)) return { ok: false, reason: `${k} must be an array of non-empty strings` };
    arrays[k] = [...v];
  }
  if (arrays.defaultBranches.length === 0) return { ok: false, reason: 'defaultBranches must name at least one branch' };
  for (const a of arrays.vitestArgs) {
    if (!a.startsWith('-')) {
      return { ok: false, reason: `vitestArgs entry ${JSON.stringify(a)} is not a flag: write a flag and its value as ONE entry (\"--config=vitest.unit.mjs\"); test paths belong in filters` };
    }
    const why = refusedVitestArg(a);
    if (why) return { ok: false, reason: `vitestArgs entry ${JSON.stringify(a)} refused: ${why}` };
  }
  for (const f of arrays.filters) if (f.startsWith('-')) return { ok: false, reason: `filters entry ${JSON.stringify(f)} is a flag; flags belong in vitestArgs` };
  let lintScript = null;
  if (own(raw, 'lintScript') && raw.lintScript !== null) {
    if (typeof raw.lintScript !== 'string' || !/^[\w:.-]+$/.test(raw.lintScript)) return { ok: false, reason: 'lintScript must be an npm script name' };
    lintScript = raw.lintScript;
  }
  return { ok: true, config: { version: 1, ciSameHost: raw.ciSameHost, runner, ...arrays, lintScript, mentionScan, budgetSeconds } };
}
