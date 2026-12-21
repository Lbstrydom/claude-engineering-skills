/**
 * @fileoverview Duplication wave, review stage: the egress checks, batching, id validation and failure handling around the
 * model that judges look-alike pairs. The model call itself is injected (`callReviewer`), so this module knows no provider.
 *
 * An identical pair is never sent: the model may not clear a copy. Everything else is checked for egress, sent in batches,
 * and each batch is judged on its own, so one failed reply leaves only its own pairs unreviewed.
 *
 * @module scripts/lib/audit/duplication-review
 */

import { BudgetStopError } from '../llm-budget.mjs';
import { redactSecrets } from '../sensitive-egress-gate.mjs';
import { resolveAndClassify } from '../sensitive-paths.mjs';
import { scanEgressPayload } from '../sensitive-egress-gate.mjs';

export const REVIEW_BATCH_SIZE = 15;

const ZERO_USAGE = () => ({ input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 });

function addUsage(total, usage) {
  if (!usage) return;
  for (const k of Object.keys(total)) total[k] += Number(usage[k]) || 0;
}

const CLASS_NOTE = Object.freeze({
  'test-helper': 'Both are test files. Keep it if it is a helper with logic (scanner, parser, fake, builder with rules); drop it if the two differ only in test data, scenario or simple setup.',
  'test-copies-production': 'One side is a test and the other is production code: does the test keep its own copy of code it should import?',
});

/** One pair as the reviewer sees it. Excerpts were captured when the files were parsed. */
function pairBlock(p) {
  const note = CLASS_NOTE[p.pairClass];
  return `### Pair ${p.id}\n`
    + `Changed: ${p.a.kind} \`${p.a.name}\` in ${p.a.path} (overlap ${p.overlap.toFixed(2)}, name ${p.name.toFixed(2)})\n`
    + `\`\`\`\n${p.a.excerpt}\n\`\`\`\n`
    + `Match: ${p.b.kind} \`${p.b.name}\` in ${p.b.path}\n`
    + `\`\`\`\n${p.b.excerpt}\n\`\`\`\n`
    + (note ? `${note}\n` : '')
    + (p.diverged ? 'These two were near-identical before this change and only the changed copy was edited: keep it if the other copy needs the same change.\n' : '');
}

/** Why a decision list is not a complete, exact answer for `ids`, or null. */
export function validateDecisions(decisions, ids) {
  if (!Array.isArray(decisions)) return 'no decisions';
  const seen = new Set();
  for (const d of decisions) {
    if (!ids.includes(d.candidateId)) return 'unknown id';
    if (d.decision !== 'keep' && d.decision !== 'drop') return 'bad decision';
    if (seen.has(d.candidateId)) return 'duplicate id';
    seen.add(d.candidateId);
  }
  return ids.every((id) => seen.has(id)) ? null : 'missing id';
}

/**
 * @param {object[]} pairs from the detector (`{id, a, b, overlap, identical, pairClass, diverged, ...}`)
 * @param {{repoRoot: string, callReviewer: (prompt: string, count: number) => Promise<{decisions?: object[]|null, usage?: object|null}|null>,
 *   batchSize?: number, gateSymbolForEgress?: (p: string, repoRoot: string) => {category: string|null}}} opts
 * @returns {Promise<{kept: Array<{pair: object, severity: 'MEDIUM'|'HIGH', rationale: string|null, direct: boolean}>,
 *   dropped: Array<{pair: object, rationale: string}>, refused: object[], unreviewed: object[], calls: number, usage: object}>}
 */
export async function reviewPairs(pairs, { repoRoot, callReviewer, batchSize: requestedBatchSize, gateSymbolForEgress = (p, root) => resolveAndClassify(p, { repoRoot: root }) }) {
  const out = { kept: [], dropped: [], refused: [], unreviewed: [], calls: 0, usage: ZERO_USAGE() };
  const sendable = [];
  for (const p of pairs) {
    if (p.identical) { out.kept.push({ pair: p, severity: 'MEDIUM', rationale: null, direct: true }); continue; }
    if (gateSymbolForEgress(p.a.path, repoRoot).category === 'sensitive' || gateSymbolForEgress(p.b.path, repoRoot).category === 'sensitive') { out.refused.push(p); continue; }
    if (!scanEgressPayload(`${p.a.excerpt}\n${p.b.excerpt}`).safe) { out.refused.push(p); continue; }
    sendable.push(p);
  }
  const batchSize = Number.isInteger(requestedBatchSize) && requestedBatchSize > 0 ? requestedBatchSize : REVIEW_BATCH_SIZE;
  let stopped = false;
  for (let i = 0; i < sendable.length; i += batchSize) {
    const batch = sendable.slice(i, i + batchSize);
    // After a budget stop nothing more is sent: the rest of the pairs are simply unreviewed.
    if (stopped) { out.unreviewed.push(...batch); continue; }
    const ids = batch.map((p) => p.id);
    const prompt = batch.map(pairBlock).join('\n---\n');
    let reply = null;
    let problem = null;
    // A reply that arrived but is not an exact answer (an id missing, repeated or unknown) is asked for once more: the
    // model is not deterministic, and one bad reply used to leave the whole batch unreviewed. A thrown call or an empty
    // reply has already been retried by the caller's own transport, so it is not asked again.
    for (let attempt = 1; attempt <= 2; attempt++) {
      reply = null;
      try { reply = await callReviewer(prompt, batch.length); } catch (err) {
        // The cause is written down (the pass's own outer catch does the same); only a code and a count leave this module.
        process.stderr.write(redactSecrets(`  Duplication: reviewer call failed — ${err?.name || 'Error'}: ${err?.message}\n`));
        if (err instanceof BudgetStopError) stopped = true;
      }
      // A failed call still spent tokens.
      out.calls += 1;
      addUsage(out.usage, reply?.usage);
      problem = validateDecisions(reply?.decisions, ids);
      if (!problem) break;
      // Why the reply was refused is written down: a refusal with no reason cannot be diagnosed afterwards.
      process.stderr.write(`  Duplication: reviewer reply refused (${problem}) for ${ids.length} pair(s), attempt ${attempt} of 2\n`);
      if (stopped || !Array.isArray(reply?.decisions)) break;
    }
    if (problem) { out.unreviewed.push(...batch); continue; }
    const byId = new Map(reply.decisions.map((d) => [d.candidateId, d]));
    for (const p of batch) {
      const d = byId.get(p.id);
      if (d.decision === 'keep') out.kept.push({ pair: p, severity: d.severity === 'HIGH' ? 'HIGH' : 'MEDIUM', rationale: d.rationale, direct: false });
      else out.dropped.push({ pair: p, rationale: d.rationale });
    }
  }
  return out;
}
