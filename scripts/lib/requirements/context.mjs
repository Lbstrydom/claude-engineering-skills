/**
 * @fileoverview Surface the requirements ledger as audit context.
 * Plan: docs/plans/requirements-layer.md — Plan-Phase B.
 *
 * `getRequirementsContext` mirrors `repo-context.mjs`'s contract (token
 * budget, graceful degrade, commit-SHA freshness). The always-loaded
 * "index" is derived in-memory from the single `ledger.json` — there is no
 * separate index file (audit R2-H3).
 *
 * @module scripts/lib/requirements/context
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from '../child-process.mjs';
import { loadLedger, deriveIndex } from './ledger.mjs';
import { listRepoFiles } from '../repo-inventory.mjs';
import { parseImports, resolveSpecifier } from '../module-graph.mjs';
import { estimateTokens } from '../repo-context.mjs';

const DEFAULT_MAX_TOKENS = 6000;

/** Code-audit framing — the historical, and still default, rubric intro. */
const DEFAULT_RUBRIC_INTRO = 'Verify the diff violates NONE of these repo invariants.';

/** Minimal glob match — `**` = any, `*` = any non-`/` run; else exact. */
function globMatch(filePath, pattern) {
  if (pattern === filePath) return true;
  if (!pattern.includes('*')) return false;
  const re = new RegExp('^' + pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\x00').replace(/\*/g, '[^/]*').replace(/\x00/g, '.*') + '$');
  return re.test(filePath);
}

/** Files changed between `sinceSha` and HEAD (for freshness). [] when unknown. */
function changedSince(sinceSha, baseDir) {
  if (!sinceSha) return null;
  try {
    return new Set(execSync(`git diff --name-only ${sinceSha} HEAD`, {
      cwd: baseDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n').map((l) => l.trim()).filter(Boolean));
  } catch {
    return null;
  }
}

/**
 * Build the requirements-rubric context block for an audit.
 *
 * @param {object} [args]
 * @param {string[]} [args.targetPaths] - the diff's changed files
 * @param {string} [args.baseDir]
 * @param {number} [args.maxTokens]
 * @param {string} [args.intro] - first line inside the block. Defaults to the
 *   code-audit framing. `/brainstorm` overrides it because a brainstorm has
 *   no diff to verify — telling the model to check one it was never given
 *   invites it to invent the diff.
 * @returns {{block:string, indexCount:number, inScopeCount:number,
 *   tokensEst:number, degraded:boolean, stale:boolean, uncoveredTargets:string[]}}
 */
export function getRequirementsContext({ targetPaths = [], baseDir = process.cwd(), maxTokens = DEFAULT_MAX_TOKENS, intro = DEFAULT_RUBRIC_INTRO } = {}) {
  const empty = {
    block: '', indexCount: 0, inScopeCount: 0, tokensEst: 0,
    degraded: true, stale: false, uncoveredTargets: [],
  };
  const ledger = loadLedger({ baseDir });
  if (!ledger.requirements.length) return empty;

  const targets = (targetPaths || []).map((p) => String(p).replace(/\\/g, '/'));
  const index = deriveIndex(ledger);

  // ── In-scope: direct OR forward-transitive (audit H3/G3) ──
  const repoFiles = (() => { try { return new Set(listRepoFiles({ baseDir }).files); } catch { return new Set(); } })();
  // Files each targetPath imports (forward edges only — cheap).
  const importedByTargets = new Set();
  for (const tp of targets) {
    let body;
    try { body = fs.readFileSync(path.join(baseDir, tp), 'utf-8'); } catch { continue; }
    for (const spec of parseImports(body)) {
      const r = resolveSpecifier({ fromFile: tp, specifier: spec, repoFiles });
      if (r.kind === 'repo') importedByTargets.add(r.resolved);
    }
  }
  const isInScope = (req) => {
    const govern = [...(req.appliesTo || []), ...(req.provenance || []).map((p) => p.file)];
    return govern.some((g) =>
      targets.some((tp) => globMatch(tp, g) || tp === g)        // direct
      || importedByTargets.has(g));                              // forward-transitive
  };

  // ── Coverage (audit R2-H2) ──
  const covered = new Set(ledger.coveredFiles || []);
  const uncoveredTargets = targets.filter((tp) => !covered.has(tp));

  // ── Freshness (audit M3) ──
  const changed = changedSince(ledger.extractionSourceSha, baseDir);
  const stale = changed
    ? (ledger.coveredFiles || []).some((f) => changed.has(f))
    : false;

  // ── Assemble, respecting the budget (audit L1 degradation order) ──
  // Active requirements only enter the enforced rubric; `needs-review` /
  // `inferred-only` appear in the index as landscape, not as rubric.
  const inScopeActive = ledger.requirements.filter((r) => r.status === 'active' && isInScope(r));
  const fullText = inScopeActive.map((r) =>
    `- [${r.id} · ${r.kind}] ${r.assertion}\n  (governs: ${[...(r.appliesTo || []), ...(r.provenance || []).map((p) => p.file)].join(', ') || '—'})`);
  const indexLines = index
    .filter((r) => !inScopeActive.some((a) => a.id === r.id))
    .map((r) => `- [${r.id} · ${r.kind} · ${r.status}] ${r.assertion}`);

  const header = [];
  if (stale) header.push('⚠ requirements ledger may be stale — in-scope files changed since extraction (run `requirements.mjs extract`)');
  if (uncoveredTargets.length) header.push(`ℹ ${uncoveredTargets.length} target file(s) not yet extracted — rubric coverage is partial`);

  let body = `<requirements_rubric>\n${intro}\n`;
  if (header.length) body += header.join('\n') + '\n';
  body += `\n## In-scope invariants (enforce):\n${fullText.join('\n') || '(none directly in scope)'}\n`;
  // Degradation: in-scope full text is never dropped; the index is added
  // only while it fits, then collapsed to per-kind summary counts.
  let idxSection = `\n## Other active/known invariants (index):\n${indexLines.join('\n')}\n`;
  if (estimateTokens(body + idxSection) > maxTokens) {
    const byKind = {};
    for (const r of index) { byKind[r.kind] = (byKind[r.kind] || 0) + 1; }
    idxSection = `\n## Other invariants (${index.length} total, summarised — budget):\n`
      + Object.entries(byKind).map(([k, n]) => `- ${k}: ${n}`).join('\n') + '\n';
  }
  let block = body + idxSection + `</requirements_rubric>`;
  if (estimateTokens(block) > maxTokens) {
    block = block.slice(0, Math.max(0, maxTokens * 4 - 40)) + '\n[truncated]\n</requirements_rubric>';
  }

  return {
    block,
    indexCount: index.length,
    inScopeCount: inScopeActive.length,
    tokensEst: estimateTokens(block),
    degraded: false,
    stale,
    uncoveredTargets,
  };
}

/**
 * Plan-audit variant: derive `targetPaths` from the plan's own referenced
 * file paths (only those that exist — `extractPlanPaths().found`), then
 * delegate to `getRequirementsContext`. A plan audit has no diff, so the
 * plan text is the only scope signal available; a plan that touches a file
 * governed by an active invariant gets that invariant surfaced at DESIGN
 * time — the cheapest point to catch "this plan violates a de-facto
 * requirement" (previously only the code audit saw the rubric).
 *
 * Dynamic import of plan-paths keeps this module load-light for the
 * existing code-audit callers that never need plan extraction.
 *
 * Root-resolution contract (deliberate asymmetry): `baseDir` locates the
 * `.requirements/` ledger ONLY. Plan-path existence checks inside
 * `extractPlanPaths` resolve against `process.cwd()` (that module has no
 * baseDir parameter — it always inspects the repo the audit runs in). In
 * every production invocation both are the repo root, so they coincide;
 * a caller passing a foreign `baseDir` (e.g. a test fixture dir) gets
 * fixture-ledger-vs-real-repo-paths semantics, which is exactly what the
 * unit tests exploit. Scope note: paths are the plan's *existing* files —
 * a planned-but-not-yet-created file can't match an `appliesTo` glob until
 * it exists (its invariants surface at code-audit time instead).
 *
 * @param {string} planContent
 * @param {object} [args]
 * @param {string} [args.baseDir] - where `.requirements/ledger.json` lives
 * @param {boolean} [args.allowInfraFiles] - mirror of --allow-infra-scope
 * @param {number} [args.maxTokens]
 * @returns {Promise<ReturnType<typeof getRequirementsContext>>}
 */
export async function getPlanRequirementsRubric(planContent, { baseDir = process.cwd(), allowInfraFiles = false, maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const { extractPlanPaths } = await import('../plan-paths.mjs');
  const { found } = extractPlanPaths(String(planContent || ''), { allowInfraFiles });
  return getRequirementsContext({ targetPaths: found, baseDir, maxTokens });
}
