/**
 * @fileoverview Human + JSON rendering for /visual-audit (plan §3, §7). Pure.
 * Two panels mirror nav-audit: a contracted-surface scorecard + the findings list.
 * A static run prints the honesty banner ("paint findings require --verify").
 *
 * @module scripts/lib/visual/render
 */

import { divergenceKey } from './drift.mjs';

const SEV_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3, info: 4 };

/**
 * @param {object} args
 * @param {boolean} args.staticMode
 * @param {string|null} [args.url]
 * @param {object[]} [args.findings]
 * @param {object[]} [args.diagnostics]
 * @param {object[]} [args.scorecard]
 * @param {string[]} [args.unverifiableSurfaces]
 * @param {string[]} [args.statesCollected]
 * @param {string[]} [args.warnings]
 * @param {number} [args.gateBlockers]
 * @param {object[]} [args.blockers] - the findings that failed the gate (post-scope, post-baseline); ALL are printed
 * @returns {string}
 */
export function renderHuman({ staticMode, url = null, findings = [], diagnostics = [], scorecard = [], unverifiableSurfaces = [], statesCollected = [], warnings = [], gateBlockers = 0, blockers = [] }) {
  const L = [];
  L.push('═══════════════════════════════════════');
  if (staticMode) {
    L.push('  /visual-audit — STATIC (no browser)');
    L.push('  ⚠ Paint findings require a live run: `visual-audit --verify <url>`');
  } else {
    L.push('  /visual-audit — LIVE VERIFY');
    L.push(`  URL: ${url}`);
    L.push(`  States: ${statesCollected.join(', ') || '(none)'}`);
  }
  L.push('═══════════════════════════════════════');

  if (staticMode) {
    L.push('', `Source-coherence diagnostics (report-only): ${diagnostics.length}`);
    for (const d of diagnostics.slice(0, 20)) L.push(`  • [${d.class}] ${d.detail}`);
    if (diagnostics.length > 20) L.push(`  …and ${diagnostics.length - 20} more`);
    // Theme-safety static lint (advisory; deterministic, no browser).
    if (findings.length) {
      L.push('', `Theme-safety lint (advisory, report-only): ${findings.length}`);
      for (const f of findings.slice(0, 20)) L.push(`  • [${f.class}] ${f.actual || f.expected || ''} ${(f.evidence || [])[0] ? `(${f.evidence[0]})` : ''}`);
      if (findings.length > 20) L.push(`  …and ${findings.length - 20} more`);
    }
    return L.join('\n');
  }

  // Scorecard
  L.push('', 'Contracted-surface scorecard:');
  if (!scorecard.length) L.push('  (no contracted surfaces)');
  for (const row of scorecard) {
    const mark = row.status === 'unverified' ? '🟡' : row.violations > 0 ? '🔴' : '🟢';
    L.push(`  ${mark} ${row.surfaceId} — ${row.status === 'unverified' ? 'UNVERIFIED (capture stall/empty)' : `${row.violations} violation(s)`}`);
  }

  // Findings. wine 65edfb56: under --gate every BLOCKING finding is printed first, in
  // full, regardless of severity or the advisory cap — a gate that exits 1 must name
  // what failed it (the blockers used to sort below the 40-line cut).
  const sorted = [...findings].sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9));
  const gated = sorted.filter((f) => f.gateEligible);
  const line = (f, tag) => {
    const loc = [f.surfaceId, f.nodeKey, f.device, f.theme].filter(Boolean).join('/');
    L.push(`  ${tag} [${f.severity}] ${f.class} — ${loc}${f.property ? ` {${f.property}}` : ''}`);
    if (f.expected || f.actual) L.push(`      expected: ${f.expected ?? '—'} | actual: ${f.actual ?? '—'}`);
  };
  const blockerSet = new Set(blockers);
  if (blockers.length) {
    L.push('', `⛔ BLOCKING findings (${blockers.length}) — these failed the gate:`);
    for (const f of [...blockers].sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9))) line(f, '⛔');
  }
  const rest = sorted.filter((f) => !blockerSet.has(f));
  L.push('', `Findings: ${findings.length} (${gated.length} gate-eligible${blockers.length ? `, ${blockers.length} blocking listed above` : ''})`);
  for (const f of rest.slice(0, 40)) line(f, f.gateEligible ? '⛔' : '·');
  if (rest.length > 40) L.push(`  …and ${rest.length - 40} more (advisory or baselined; all are in the --out/--format json envelope)`);

  if (unverifiableSurfaces.length) L.push('', `⚠ Unverifiable surfaces (degraded, not gated): ${unverifiableSurfaces.join(', ')}`);
  for (const w of warnings) L.push(`⚠ ${w}`);
  L.push('', gateBlockers > 0 ? `⛔ ${gateBlockers} gate-blocking finding(s) on the changed surface` : '✓ no gate-blocking findings on the changed surface');
  return L.join('\n');
}

/** Build the JSON envelope (the `--out`/`--format json` payload). */
export function buildJson({ staticMode, url, findings, diagnostics, scorecard, unverifiableSurfaces, statesCollected, warnings, gateBlockers, blockers, bundle }) {
  return {
    bundle: bundle ? { sha: bundle.sha, source: bundle.source, dirty: !!bundle.dirty } : null,
    mode: staticMode ? 'static' : 'verify',
    url: url ?? null,
    statesCollected: statesCollected ?? [],
    findings: findings ?? [],
    diagnostics: diagnostics ?? [],
    scorecard: scorecard ?? [],
    unverifiableSurfaces: unverifiableSurfaces ?? [],
    warnings: warnings ?? [],
    gateBlockers: gateBlockers ?? 0,
    blockingFindings: (blockers ?? []).map((f) => ({ ...f, divergenceKey: divergenceKey(f) })),
  };
}

/** Build the per-surface scorecard from findings + capture status. */
export function buildScorecard(surfaces, findings, unverifiableSurfaces) {
  const unver = new Set(unverifiableSurfaces || []);
  const violationsBySurface = new Map();
  for (const f of findings || []) {
    if (!f.gateEligible) continue;
    violationsBySurface.set(f.surfaceId, (violationsBySurface.get(f.surfaceId) || 0) + 1);
  }
  return (surfaces || []).map((s) => ({
    surfaceId: s.id,
    status: unver.has(s.id) ? 'unverified' : 'verified',
    violations: violationsBySurface.get(s.id) || 0,
  }));
}
