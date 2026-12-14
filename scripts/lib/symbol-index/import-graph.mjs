/**
 * @fileoverview The dependency-cruiser pass: layering violations, import edges and the extraction coverage record.
 *
 * Split out of `symbol-index/extract.mjs`.
 *
 * @module scripts/lib/symbol-index/import-graph
 */

import path from 'node:path';
import fs from 'node:fs';
import { cruise, allExtensions } from 'dependency-cruiser';
import { PYTHON_EXT_ALLOWLIST } from '../sensitive-egress-gate.mjs';
import { CRUISABLE_EXTENSIONS, assessExtractionCoverage, assertExtractionExhaustive } from './graph-coverage.mjs';
import { COVERAGE_DEFAULTS } from './graph-verdict.mjs';
import { describeParserGap } from './parser-gap.mjs';
import { buildCruiseOptions } from './cruise-options.mjs';
import { emit } from '../cli-io.mjs';
import { emitProgress } from './extract-progress.mjs';

/**
 * Walk the file-to-file graph + emit any layering violations.
 * Violations come from `.dependency-cruiser.cjs` config if present in repo,
 * else default heuristics.
 *
 * Also MEASURES its own blindness (plan §2.1, Phase 2). This is the only place
 * that holds both layers' views of the repo — `enumerateFiles`' whole-repo
 * inventory and the cruise result — so it is the only place the two can be
 * compared without re-deriving one of them and reintroducing the very
 * disagreement being measured.
 *
 * @param {string} repoRoot
 * @param {{eligible?: string[]|null, sampleCap?: number, disowned?: Set<string>|null}} [opts]
 *   opts.disowned — repo-relative paths that are gitignored-and-untracked, so
 *   edges touching them are not this repo's import graph. `null` means
 *   ownership was not classified; every path is then treated as owned.
 *   opts.eligible — the coverage DENOMINATOR (§2.1.1). `null` on an incremental
 *   run: coverage is a full-run measurement, so a partial run emits no coverage
 *   line at all and `refresh.mjs` copies the prior row forward as stale (§2.1.3
 *   row 4) rather than choosing between a fresh partial number and a stale
 *   whole one.
 * @returns {{violationCount: number, importCount?: number, coverage?: object}}
 */
export async function extractGraphAndViolations(repoRoot, opts = {}) {
  const {
    eligible = null, sampleCap = COVERAGE_DEFAULTS.sampleCap, disowned = null, python = null,
    ownedFiles = [], ownershipDegraded = false,
  } = opts;
  const measure = Array.isArray(eligible);
  // R1 audit Gemini-G1: don't hardcode ['scripts', 'src'] — many repos use
  // lib/, app/, components/, pages/, api/, etc. Auto-detect any top-level
  // source-looking directory, then fall back to repo root if nothing matches.
  // What is excluded (junk dirs, disowned trees): lib/symbol-index/cruise-options.mjs.

  // Common JS/TS source-dir conventions, plus a fallback to the repo root
  // (dep-cruiser will then walk everything not excluded above).
  //
  // KNOWN LIMITATION — this allowlist is a silent-blindness generator. The
  // `targets.length === 0` fallback below only fires when a repo matches
  // NOTHING here, so a repo using a dir name absent from this list gets a
  // SMALLER import graph. That is exactly how `tests/` went unseen: only
  // `scripts/` matched, so the largest domain in this repo (380 files)
  // produced zero observed edges for months while being fully symbol-indexed
  // by enumerateFiles(), which walks the whole repo. Two layers of one
  // pipeline disagreeing about what the repo contains.
  //
  // It is no longer SILENT (2026-07-18, plan §2.1.1): the coverage measurement
  // below holds the cruise result against the whole-repo eligible universe, so
  // an unlisted layout now surfaces as a number and a `degraded` verdict. The
  // allowlist deliberately still selects targets unchanged — measuring the
  // blindness is this plan's scope; removing it is unified discovery, which
  // stays out of scope precisely because it cannot fix a resolution defect:
  // docs/plans/observed-graph-discovery-unification.md §3.1
  const COMMON_SOURCE_DIRS = [
    'scripts', 'src', 'lib', 'app', 'apps', 'packages',
    'components', 'pages', 'server', 'api', 'routes',
    'frontend', 'backend', 'client',
    'tests',
  ];
  let targets = COMMON_SOURCE_DIRS
    .map(d => path.join(repoRoot, d))
    .filter(p => fs.existsSync(p));
  if (targets.length === 0) targets = [repoRoot];

  let result;
  const startedAt = Date.now();
  try {
    result = await cruise(targets, await buildCruiseOptions({
      repoRoot, disowned, ownedFiles, ownershipDegraded, log: emitProgress,
    }));
  } catch (err) {
    emitProgress(`dep-cruiser failed: ${err.message}`);
    // A failed cruise used to be indistinguishable from a repo with no
    // imports — same `{violationCount: 0}`, `importCount` undefined. Now it
    // says so: `outcome: 'failed'` carries null counts (NOT zero; zero is a
    // measurement, null is the absence of one) and the verdict oracle maps it
    // to `unverified` / `extraction_failed` at precedence row 1.
    if (measure) {
      const coverage = assessExtractionCoverage({
        outcome: 'failed', elapsedMs: Date.now() - startedAt,
      });
      emitCoverage(coverage);
      emitProgress('coverage: unverified (extraction_failed)');
      return { violationCount: 0, coverage };
    }
    return { violationCount: 0 };
  }
  const elapsedMs = Date.now() - startedAt;

  const violations = (result.output?.summary?.violations || []);
  for (const v of violations) {
    emit({
      type: 'violation',
      ruleName: v.rule?.name || 'unknown',
      fromPath: path.relative(repoRoot, v.from || '').replace(/\\/g, '/'),
      toPath: path.relative(repoRoot, v.to || '').replace(/\\/g, '/'),
      severity: v.rule?.severity || 'warn',
      comment: v.rule?.comment || null,
    });
  }

  // Plan §2.6 — emit file-level import edges for "Where used" rendering
  // and /explain caller-domain analysis. Filter out external deps via
  // cruiser-emitted metadata (Gemini-R1-G3, Gemini-R2-G1).
  const modules = result.output?.modules || [];
  let importCount = python?.importCount ?? 0;
  // Every dependency the cruise offered lands in exactly ONE bucket. Each of
  // these three drops is individually defensible and none was ever counted —
  // that silence is the defect (plan §2.1.2). `cruisedEdges` is the total the
  // exhaustivity assertion holds them to.
  // Python's edges (python-extract.mjs) were bucketed by the same rules; seed them in.
  const edges = {
    external: 0, selfEdge: 0, escaping: 0, unresolved: 0, disowned: 0, persisted: 0, ...python?.buckets,
  };
  let cruisedEdges = python?.offered ?? 0;
  // `disowned == null` means ownership was never classified (restricted run, or
  // git unavailable) — every path is then treated as owned, which is the
  // pre-2026-09-04 behaviour and the fail-open direction.
  const isDisowned = (rel) => disowned != null && disowned.has(rel);
  for (const m of modules) {
    if (!m.source) continue;
    const importer = path.relative(repoRoot, m.source).replace(/\\/g, '/');
    for (const d of (m.dependencies || [])) {
      cruisedEdges++;
      // An unresolved dependency's `resolved` is the raw SPECIFIER, not a path
      // — `@workbench/core/persistence`, which the lines below would then
      // persist as though it were a file. It is neither external (it may well
      // name repo code whose `exports` map does not expose that subpath) nor a
      // real edge; it is a resolution failure, and counting it as one is what
      // stops it from resurfacing downstream as an un-attributable endpoint.
      if (d.couldNotResolve) { edges.unresolved++; continue; }
      if (!isInternalEdge(d)) { edges.external++; continue; }
      const imported = path.relative(repoRoot, d.resolved).replace(/\\/g, '/');
      // Skip self-edges and edges that escape the repo (..)
      if (imported === importer) { edges.selfEdge++; continue; }
      if (imported.startsWith('..')) { edges.escaping++; continue; }
      // Either endpoint disowned ⇒ not this repo's import graph. Checked on
      // BOTH ends deliberately: a vendored tree's internal edges are the bulk
      // of the noise (the importer side), while an edge FROM owned code INTO a
      // vendored tree is the one that would otherwise fabricate a domain
      // dependency the repo cannot act on (the target side).
      if (isDisowned(importer) || isDisowned(imported)) { edges.disowned++; continue; }
      emit({ type: 'import', importer, imported });
      edges.persisted++;
      importCount++;
    }
  }

  if (!measure) return { violationCount: violations.length, importCount };

  const coverage = assessExtractionCoverage({
    outcome: 'ok',
    eligible,
    cruisedSources: [...modules.map(m => m.source).filter(Boolean), ...(python?.cruisedSources ?? [])],
    repoRoot,
    // dep-cruiser emits `source` relative to ITS process CWD, which is not
    // necessarily repoRoot. Resolving against repoRoot is correct only when
    // the two coincide — the assumption normalizeRepoPath exists to remove.
    cruisedBase: process.cwd(),
    elapsedMs,
    edges,
    sampleCap,
    availableExtensions: unionAvailable(availableCruiserExtensions(), python?.availableExtensions),
    candidateExtensions: INDEXABLE_EXTENSIONS,
  });

  const exhaustive = assertExtractionExhaustive(coverage, cruisedEdges);
  if (!exhaustive.ok) {
    // Loud, but never fatal (#16): a bucket that stops adding up is a NEW
    // silent loss site, which is worth shouting about — and is still better
    // information than a failed refresh.
    emitProgress(`WARNING: edge buckets do not account for every cruised edge `
      + `(counted ${exhaustive.actual}, cruise offered ${exhaustive.expected}). `
      + `A filter was likely added without a bucket — see plan §2.1.2.`);
  }

  emitCoverage(coverage);
  const pct = coverage.ratio == null ? 'n/a' : `${(coverage.ratio * 100).toFixed(1)}%`;
  emitProgress(`coverage: ${coverage.cruised}/${coverage.eligible} eligible source files `
    + `cruised (${pct}) in ${elapsedMs}ms — edges: ${edges.persisted} persisted, `
    + `${edges.external} external, ${edges.selfEdge} self, ${edges.escaping} escaping, `
    + `${edges.unresolved} unresolved, ${edges.disowned} disowned`);
  for (const line of describeParserGap(coverage.parser)) emitProgress(line);

  return { violationCount: violations.length, importCount, coverage };
}

/**
 * dep-cruiser's own answer to "which extensions can I parse in THIS install",
 * as `.ext` strings. `null` when it cannot be asked — the absence of an
 * observation, never an assumption that everything is available.
 *
 * Wrapped rather than read inline so the failure mode is a `null` the coverage
 * record reports as `known:false`, not a throw that takes the whole refresh
 * down over a diagnostic.
 *
 * @returns {string[]|null}
 */
/** Every extension this pipeline indexes: dep-cruiser's candidates plus the Python stage's. */
export const INDEXABLE_EXTENSIONS = Object.freeze([...CRUISABLE_EXTENSIONS, ...PYTHON_EXT_ALLOWLIST]);
/** `null` (dep-cruiser could not be asked) stays `null` — never upgraded to a partial claim. */
const unionAvailable = (cruiser, extra) => (cruiser == null ? null : [...cruiser, ...(extra ?? [])]);

function availableCruiserExtensions() {
  try {
    if (!Array.isArray(allExtensions)) return null;
    return allExtensions.filter((e) => e?.available === true).map((e) => e.extension);
  } catch {
    return null;
  }
}

/**
 * Emit the extraction-layer coverage record for `refresh.mjs` to persist
 * (plan §2.1.7). Extract owns ONLY the extraction layer — the verdict,
 * `measuredAt`, and the `refreshId` it is keyed on all belong to the parent
 * process, which is the one that knows the snapshot identity. Emitting a
 * verdict here would create a second oracle.
 *
 * `schemaVersion` ships from day one so a future shape change is a version
 * bump rather than a guess at the reader.
 */
function emitCoverage(extraction) {
  emit({ type: 'coverage', schemaVersion: 1, extraction });
}

/**
 * Determine whether a dep-cruiser dependency edge points at an internal
 * file (worth persisting) versus an external dep (node_modules, Node
 * builtin) we should skip.
 *
 * Plan v6 §2.6 — uses dep-cruiser's `coreModule` flag and
 * `dependencyTypes` array as primary signals (Gemini-R2-G1: string
 * matching alone misses `fs/promises`, `util/types`, `stream/web` —
 * core modules with slashes). String checks are defence-in-depth.
 *
 * Exported for unit testing.
 */
export function isInternalEdge(dep) {
  if (!dep || typeof dep.resolved !== 'string') return false;
  // Authoritative dep-cruiser metadata
  if (dep.coreModule === true) return false;
  const types = dep.dependencyTypes || [];
  if (types.includes('core')) return false;
  if (types.includes('npm')) return false;
  if (types.includes('npm-dev')) return false;
  if (types.includes('npm-optional')) return false;
  if (types.includes('npm-peer')) return false;
  if (types.includes('npm-bundled')) return false;
  // Defence-in-depth string checks
  const r = dep.resolved;
  if (r.includes('node_modules/') || r.includes('node_modules\\')) return false;
  if (r.startsWith('node:')) return false;
  return true;
}
