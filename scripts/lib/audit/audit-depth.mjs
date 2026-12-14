/**
 * @fileoverview How deep a code-audit round goes, decided from the risk of the change, and
 * the one vocabulary every record of it uses.
 *
 * `light` skips the high-reasoning passes and is the ONE outcome that has to be earned: every
 * changed file and every file the round would read is positively low-risk. Anything missing,
 * unreadable or thrown is `full`. A risky path never gets less than today.
 *
 * Plan: `docs/plans/audit-depth-by-risk.md` (D1-D5).
 *
 * @module scripts/lib/audit/audit-depth
 */
import nodeFs from 'node:fs';
import path from 'node:path';
import { classifyPath, resolveAndClassify } from '../sensitive-paths.mjs';
import { matchFileKind } from '../file-taxonomy.mjs';
import { loadPathRules, RULES_DIR } from '../path-rules.mjs';
import { globMatch } from '../glob-match.mjs';
import { isTestFile } from './path-classifiers.mjs';

export const CLASSIFIER_VERSION = 1;

/** Passes a light round does not run: the high-reasoning ones (and `wiring`, which reads the same source). */
export const LIGHT_SKIPPED_PASSES = Object.freeze(['wiring', 'backend', 'frontend']);

export const DEPTH_ARGS = Object.freeze(['auto', 'full', 'light']);

/**
 * Markdown is `declarative` to the taxonomy (skills and agent files are behaviour), so only
 * prose that documents counts: `docs/`, and the root README, CHANGELOG and status log.
 * `docs/audit/` is excluded: its shared references are copied into skills.
 */
const isProseDoc = (p) => (/^docs\/(?!audit\/).*\.md$/i.test(p) || /^(README|CHANGELOG|status)\.md$/i.test(p));

const INSTRUCTION_DIRS = [`${RULES_DIR}/`, '.github/instructions/'];

/**
 * Ordered: the first match names the file. `source` is the catch-all, so a file nothing
 * recognises is elevated rather than low-risk.
 */
export const RISK_CLASSES = Object.freeze([
  { name: 'sensitive', elevated: true, match: (f) => f.category === 'sensitive' },
  // A rule edit changes the audit's own rubric, whatever its extension says.
  { name: 'audit-config', elevated: true, match: (f) => INSTRUCTION_DIRS.some((d) => f.path.startsWith(d)) },
  { name: 'rule-scoped', elevated: true, match: (f, { globs }) => globs.some((g) => globMatch(g, f.path)) },
  { name: 'generated', elevated: false, match: (f) => f.category === 'generatedNoise' },
  { name: 'test', elevated: false, match: (f) => isTestFile(f.path) },
  { name: 'doc', elevated: false, match: (f) => isProseDoc(f.path) || matchFileKind(f.path).kind === 'non-code' },
  { name: 'source', elevated: true, match: () => true },
]);

/** Low-risk without being asked. `test` joins only under an explicit `--depth light`. */
const AUTO_LOW_RISK = new Set(['generated', 'doc']);

/**
 * The names a changed path answers to: itself and, when it is on disk, the file it resolves to,
 * so a symlink cannot borrow a low-risk name. Only a confirmed absence (a deletion, a rename
 * source) is classified by name alone; any other filesystem error propagates and fails closed.
 */
function namesOf(rel, { repoRoot, fs }) {
  try {
    fs.lstatSync(path.resolve(repoRoot, rel));
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
    return [{ path: rel, category: classifyPath(rel) }];
  }
  const r = resolveAndClassify(rel, { repoRoot, fs });
  if (r.escapedRepo || r.resolutionFailed || r.category === 'sensitive') return [{ path: rel, category: 'sensitive' }];
  const target = path.relative(fs.realpathSync(repoRoot), fs.realpathSync(path.resolve(repoRoot, rel))).replaceAll('\\', '/');
  const own = { path: rel, category: r.category };
  return target === rel ? [own] : [own, { path: target, category: classifyPath(target) }];
}

/** The most restrictive class any of the path's names falls in. */
export function classifyChangeRisk(rel, { repoRoot, globs = [], fs = nodeFs }) {
  const found = namesOf(rel.replaceAll('\\', '/'), { repoRoot, fs })
    .map((file) => RISK_CLASSES.find((c) => c.match(file, { globs })));
  // Elevated first, then a class that needs asking (`test`): a doc name must not hide either.
  return (found.find((c) => c.elevated) ?? found.find((c) => !AUTO_LOW_RISK.has(c.name)) ?? found[0]).name;
}

const countsText = (counts) => Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');

function decide({ changed, excluded, subject, scopeMode, requested, repoRoot, loadRules, classify }) {
  if (scopeMode !== 'diff') return { reason: `scope-${scopeMode ?? 'unknown'}` };
  if (!Array.isArray(changed) || changed.length === 0) return { reason: 'no-diff-scope' };
  // null/absent means an unfiltered run: the passes would read far more than the change.
  if (!Array.isArray(subject) || subject.length === 0) return { reason: 'unbounded-subject' };
  if (changed.some((c) => c.kindKnown === false)) return { reason: 'change-kinds-unknown' };
  const rules = loadRules({ repoRoot });
  if (rules.status !== 'measured' && rules.status !== 'absent') return { reason: `path-rules-${rules.status}` };
  const globs = rules.rules.flatMap((r) => r.parsed?.paths ?? []);

  const paths = new Set([
    ...changed.flatMap((c) => [c.path, c.renamedFrom]),
    ...(excluded?.infra ?? []), ...(excluded?.user ?? []),
    ...subject,
  ].filter(Boolean));
  const counts = {};
  for (const p of paths) {
    const name = classify(p, { repoRoot, globs });
    counts[name] = (counts[name] ?? 0) + 1;
  }
  const elevated = Object.keys(counts).filter((n) => RISK_CLASSES.find((c) => c.name === n)?.elevated !== false);
  if (elevated.length > 0) {
    const n = elevated.reduce((sum, k) => sum + counts[k], 0);
    const lead = requested === 'light' ? 'light-refused: ' : '';
    return { counts, reason: `${lead}${n} elevated (${countsText(Object.fromEntries(elevated.map((k) => [k, counts[k]])))})` };
  }
  if (requested !== 'light' && Object.keys(counts).some((n) => !AUTO_LOW_RISK.has(n))) {
    return { counts, reason: `tests need --depth light (${countsText(counts)})` };
  }
  return { counts, light: true, reason: `low-risk only (${countsText(counts)})` };
}

/**
 * @returns {{depth: 'full'|'light'|'custom', pipeline: 'legacy', reason: string, requested: string,
 *   counts: Object<string, number>, classifierVersion: number, skippedPasses: string[], effectivePasses: string[]}}
 */
export function resolveAuditDepth({
  changed = null, excluded = null, subject = null, scopeMode = null, passFilter = null, requested = 'auto',
  env = process.env, repoRoot = process.cwd(), loadRules = loadPathRules, classify = classifyChangeRisk,
}) {
  const record = (depth, reason, counts = {}) => ({
    depth, pipeline: 'legacy', reason, requested, counts, classifierVersion: CLASSIFIER_VERSION,
    skippedPasses: depth === 'light' ? [...LIGHT_SKIPPED_PASSES] : [], effectivePasses: [],
  });
  if (passFilter?.length) return record('custom', 'explicit-passes');
  // The CLI refuses these; a caller that skipped it gets the deep round, never `auto`.
  if (!DEPTH_ARGS.includes(requested) || (env.AUDIT_DEPTH && env.AUDIT_DEPTH !== 'full')) return record('full', 'invalid-depth-argument');
  if (env.AUDIT_DEPTH === 'full' || requested === 'full') return record('full', 'forced');
  try {
    const d = decide({ changed, excluded, subject, scopeMode, requested, repoRoot, loadRules, classify });
    return record(d.light ? 'light' : 'full', d.reason, d.counts);
  } catch (e) {
    return record('full', `classification-error (${e?.message ?? e})`);
  }
}

/** The tiered pipeline chooses its own passes; its depth is stated as not classified. */
export const stampTieredDepth = (result) => Object.assign(result, {
  _depth: { depth: 'unclassified', pipeline: 'tiered', reason: 'tiered-pipeline', classifierVersion: CLASSIFIER_VERSION },
});

/**
 * `--depth` and `AUDIT_DEPTH`, strictly: a typo must never fall through to `auto`.
 * @returns {{requested: string}|{error: string}}
 */
export function parseDepthArg(args, env = process.env) {
  // Unread, `--depth=full` would fall through to `auto`.
  if (args.some((a) => a.startsWith('--depth='))) return { error: '--depth takes its value as the next argument, not after "="' };
  const i = args.indexOf('--depth');
  // A second one would be ignored, so `--depth light --depth full` would run light.
  if (i !== args.lastIndexOf('--depth')) return { error: '--depth given more than once' };
  const requested = i === -1 ? 'auto' : args[i + 1];
  if (!DEPTH_ARGS.includes(requested)) return { error: `--depth must be one of ${DEPTH_ARGS.join('|')} (got: ${requested ?? 'nothing'})` };
  if (env.AUDIT_DEPTH && env.AUDIT_DEPTH !== 'full') return { error: `--depth must be one of ${DEPTH_ARGS.join('|')}; AUDIT_DEPTH accepts only "full" (got: ${env.AUDIT_DEPTH})` };
  return { requested };
}

/** The CLI form of {@link parseDepthArg}: exits 2 before any pass runs. */
export function readDepthArgOrExit(args, env = process.env) {
  const parsed = parseDepthArg(args, env);
  if (parsed.error) {
    process.stderr.write(`${parsed.error}\n`);
    process.exit(2);
  }
  return parsed.requested;
}

export const describeDepth = (d) => `[depth] ${d.depth} — ${d.reason}`;

/** Appended to the summary line for every non-full round; nothing for `full`. */
export const formatDepthSuffix = (d) => (d && d.depth !== 'full' ? ` | depth: ${d.depth} (${d.reason})` : '');
