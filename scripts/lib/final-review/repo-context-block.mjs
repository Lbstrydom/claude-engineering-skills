/**
 * @fileoverview The repository inventory block of the final-review envelope, moved unchanged out of
 * `scripts/gemini-review.mjs`. Which calls include it is the caller's decision.
 *
 * @module scripts/lib/final-review/repo-context-block
 */
import { getRepoContext } from '../repo-context.mjs';

// Adaptive repo-context (Phase 3 — adaptive-context-blast-radius): give
// the final reviewer the repo file inventory so it can FALSIFY factual
// "missing module" claims in the transcript instead of only judging the
// deliberation. T1 (with the changed files) for a code review; T0 for a
// plan review. Non-blocking — a failure just omits the block.
// Reduced scopes drop this block entirely (~8000 tokens) — it is the single
// largest bounded saving available, and a second reviewer working from the
// diff does not need a repo-wide inventory to find what the first missed.
/** @returns {string} the block, or '' when there is none; a failure never blocks a review */
export function buildRepoContextBlock({ auditMode, changedFiles }) {
  let repoContextBlock = '';
  try {
    const rc = getRepoContext({
      tier: auditMode === 'plan' ? 'T0' : 'T1',
      scope: auditMode === 'plan' ? 'plan' : 'diff',
      targetPaths: changedFiles, baseDir: process.cwd(),
    });
    if (rc.block) {
      repoContextBlock = `## Repository Context (tier ${rc.resolvedTier})\n${rc.block}`;
    }
    // LOG the structured coverage; never re-render it. `rc.block` already
    // carries the one rendering (repo-context.mjs's one-rendering rule) —
    // emitting it again here would put two differently-formatted coverage
    // statements in front of the model. This line is for the OPERATOR.
    if (rc.truncated) {
      const dropped = (rc.coverage?.sections || [])
        .filter((x) => x.state !== 'full')
        .map((x) => `${x.id}=${x.state}(${x.shown}/${x.total})`).join(' ');
      process.stderr.write(
        `  [repo-context] tier ${rc.requestedTier}→${rc.resolvedTier} `
        + `(~${rc.tokensEst} tok) TRUNCATED ${dropped || '(unitemised)'}\n`);
    }
  } catch { /* non-blocking */ }
  return repoContextBlock;
}
