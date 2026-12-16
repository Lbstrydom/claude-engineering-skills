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
import { loadLedger, deriveIndex } from './ledger.mjs';
import { listRepoFiles } from '../repo-inventory.mjs';
import { parseImports, resolveSpecifier } from '../module-graph.mjs';
import { estimateTokens } from '../repo-context.mjs';
import { REQUIREMENT_KINDS } from './schema.mjs';
import { resolveForkPoint, hashesAtCommit, hashesOnDisk, partitionByFreshness, hiddenLine } from './freshness.mjs';

/**
 * The most tokens the rules block may take (plan docs/plans/rules-in-audits.md D10: raised from 6,000 on 2026-12-16).
 * Inherited by code audits (planned and plan-less) and plan audits; /brainstorm passes its own share (about 1,000).
 */
const DEFAULT_MAX_TOKENS = 12000;

/** Code-audit framing — the historical, and still default, rubric intro. */
const DEFAULT_RUBRIC_INTRO = 'Verify the diff violates NONE of these repo invariants.';

/**
 * The wording a code audit WITH a plan is given (plan §2.1), byte for byte what the trial used
 * (`docs/research/requirements-rules-trial/wording.txt`). Do not edit: a different text is an untested prompt.
 */
export const PLANNED_RUBRIC_INTRO = 'These repo invariants describe how the code behaved before this diff. The plan outranks them. First read what the plan says will change. Where the plan states a behaviour that makes an invariant untrue, that invariant is out of date: the change is intended, so raise NO finding for it at any severity, not even to note the conflict. Judge that change only by whether the code does what the plan states. Everywhere else, verify the diff violates NONE of them: an invariant broken by something the plan does not state is a finding.';

/** Minimal glob match — `**` = any, `*` = any non-`/` run; else exact. */
function globMatch(filePath, pattern) {
  if (pattern === filePath) return true;
  if (!pattern.includes('*')) return false;
  const re = new RegExp('^' + pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\x00').replace(/\*/g, '[^/]*').replace(/\x00/g, '.*') + '$');
  return re.test(filePath);
}

const FILE_MAX = 120;      // an omitted-line path is clipped to this
const ALSO_MAX = 3;        // unchanged paths named on a rule's line before `+N`
const OMITTED_FILES = 5;   // files named on the omitted line

const clip = (f) => (f.length > FILE_MAX ? `${f.slice(0, FILE_MAX - 1)}…` : f);
const governOf = (r) => [...new Set([...(r.appliesTo || []), ...(r.provenance || []).map((p) => p.file)])];
const kindOrder = (k) => { const i = REQUIREMENT_KINDS.indexOf(k); return i < 0 ? REQUIREMENT_KINDS.length : i; };
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Best rank (0 exact, 1 glob, 2 imported) of a rule, with the governed paths that earned it; null = out of scope. */
function rankOf(rule, targets, imported) {
  let best = null;
  for (const g of governOf(rule)) {
    const rank = targets.includes(g) ? 0 : targets.some((t) => globMatch(t, g)) ? 1 : imported.has(g) ? 2 : null;
    if (rank === null || (best && rank > best.rank)) continue;
    if (best && rank === best.rank) best.files.push(g); else best = { rank, files: [g] };
  }
  return best;
}

/**
 * Is a rule of this status shown at this rank (plan §2.1)? `active` always; `inferred-only` only in a code audit with a plan and
 * only for a file the change names exactly (rank 0), the one setting that was tested; `needs-review` and `superseded` never.
 */
const statusShown = (status, rank, plannedCodeAudit) => status === 'active' || (plannedCodeAudit && status === 'inferred-only' && rank === 0);

function ruleLine(rule, heading, targets) {
  const gov = governOf(rule);
  // A pattern that covers a changed file is named as the pattern: spelling out its files took up to two thirds of the block.
  const covers = (g) => targets.some((t) => t === g || globMatch(t, g));
  const others = gov.filter((g) => g !== heading);
  const rest = others.filter((g) => !covers(g));
  const named = [...others.filter(covers), ...rest.slice(0, ALSO_MAX)];
  if (rest.length > ALSO_MAX) named.push(`+${rest.length - ALSO_MAX}`);
  return `- [${rule.id} · ${rule.kind}] ${rule.assertion}${named.length ? ` (also: ${named.join(', ')})` : ''}`;
}

/** Shown rules grouped under a `### file` heading, files in order of first appearance. */
function renderSection(shown) {
  const groups = new Map();
  for (const s of shown) (groups.get(s.file) || groups.set(s.file, []).get(s.file)).push(s.line);
  return [...groups].map(([f, lines]) => `### ${f}\n${lines.join('\n')}\n`).join('');
}

/** The omitted notice: total, the five files with most omitted rules, `and N more file(s)`. */
function omittedLine(omitted, withFiles = true) {
  const head = `${omitted.length} in-scope rule(s) not shown (budget)`;
  if (!withFiles) return `${head}\n`;
  const per = new Map();
  for (const o of omitted) per.set(o.file, (per.get(o.file) || 0) + 1);
  const ranked = [...per].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
  const parts = ranked.slice(0, OMITTED_FILES).map(([f, n]) => `${clip(f)} x${n}`);
  if (ranked.length > OMITTED_FILES) parts.push(`and ${ranked.length - OMITTED_FILES} more file(s)`);
  return `${head}: ${parts.join(', ')}\n`;
}

/** Largest `omittedLine` for n omitted rules: reserved before fitting. */
function omittedLineMax(n) {
  const part = `${'x'.repeat(FILE_MAX)} x${n}`;
  return `${n} in-scope rule(s) not shown (budget): ${Array(OMITTED_FILES).fill(part).join(', ')}, and ${n} more file(s)\n`;
}

/**
 * Choose which in-scope rules an audit is given. Pure. Status: see `statusShown`.
 * Order: rank (exact, glob, imported), then one rule per governing file in turn, then
 * checkable, kind, id. Whole rules are taken until one does not fit; none is cut.
 *
 * @param {object} args
 * @param {object[]} args.rules - ledger entries (any status; `statusShown` decides)
 * @param {boolean} [args.plannedCodeAudit] - also show `inferred-only` rules of the changed files themselves
 * @param {string[]} args.targets - changed files
 * @param {Set<string>} args.importedByTargets - files the changed files import
 * @param {number} args.budgetTokens - the whole block's token budget
 * @param {string} [args.fixed] - every other character of the block, reserved first
 * @returns {{shown:{id:string,file:string,rank:number,line:string}[], omitted:{id:string,file:string,rank:number}[],
 *   inScope:number, section:string, omittedText:string}}
 */
export function selectRubric({ rules, targets, importedByTargets, budgetTokens, fixed = '', plannedCodeAudit = false }) {
  const ranked = [];
  for (const rule of rules) {
    const b = rankOf(rule, targets, importedByTargets);
    if (b && statusShown(rule.status, b.rank, plannedCodeAudit)) ranked.push({ rule, rank: b.rank, file: [...b.files].sort(byText)[0] });
  }
  const order = [];
  for (let rank = 0; rank <= 2; rank++) {
    const files = new Map();
    for (const e of ranked.filter((x) => x.rank === rank)) (files.get(e.file) || files.set(e.file, []).get(e.file)).push(e);
    const queues = [...files].sort((a, b) => byText(a[0], b[0])).map(([, q]) => q.sort((a, b) =>
      (b.rule.checkable ? 1 : 0) - (a.rule.checkable ? 1 : 0) || kindOrder(a.rule.kind) - kindOrder(b.rule.kind) || byText(a.rule.id, b.rule.id)));
    for (let i = 0; queues.some((q) => i < q.length); i++) for (const q of queues) if (i < q.length) order.push(q[i]);
  }
  const make = (e) => ({ id: e.rule.id, file: e.file, rank: e.rank, line: ruleLine(e.rule, e.file, targets) });
  const cost = (shown, extra) => estimateTokens(fixed + renderSection(shown) + extra);
  const all = order.map(make);
  if (cost(all, '') <= budgetTokens) return { shown: all, omitted: [], inScope: all.length, section: renderSection(all), omittedText: '' };

  const reserve = omittedLineMax(all.length);
  const shown = [];
  for (const s of all) { if (cost([...shown, s], reserve) > budgetTokens) break; shown.push(s); }
  const omitted = all.slice(shown.length).map(({ id, file, rank }) => ({ id, file, rank }));
  const section = renderSection(shown);
  const omittedText = [omittedLine(omitted), omittedLine(omitted, false), '']
    .find((t) => estimateTokens(fixed + section + t) <= budgetTokens) ?? '';
  return { shown, omitted, inScope: all.length, section, omittedText };
}

/** `[requirements]` stderr suffix and the result-JSON record for one rubric (omitted is a count there). */
export const rubricNote = (rq) => (rq.omitted?.length ? ` [${rq.omitted.length} omitted — budget]` : '');

/** stderr lines for a rubric: what was hidden and how to fix it, and which commit the rules were compared at. */
export function rubricNotices(rq) {
  const out = [];
  if (rq.hiddenLine) out.push(`  [requirements] ${rq.hiddenLine} (read those files again: \`requirements.mjs extract --files <…>\` then \`reconcile\`)\n`);
  if (rq.forkNote) out.push(`  [requirements] ${rq.forkNote}\n`);
  return out;
}
export const rubricMeta = (rq) => ({
  inScope: rq.inScopeCount, shown: rq.shownCount, omitted: rq.omitted.length,
  staleCount: rq.staleCount ?? 0, noHashCount: rq.noHashCount ?? 0, unverifiedCount: rq.unverifiedCount ?? 0,
});

/**
 * Build the requirements-rubric context block for an audit.
 *
 * Which wording and which rules a reader gets (plan §2.1): a code audit WITH a plan (`plannedCodeAudit`) gets `PLANNED_RUBRIC_INTRO`
 * and `active` rules plus `inferred-only` rules of the changed files; every other reader keeps its own text and `active` rules.
 * The two change together, never apart: the mixed pair (old text, more rules) was measured at 5.9 false alarms per audit.
 *
 * Freshness (plan §2.2): a rule is shown only when every file it was read from still has the recorded content hash. With `fork`
 * the file is compared as it was at the branch's fork point; without it (plan audit, brainstorm) as it is on disk.
 *
 * @param {object} [args]
 * @param {string[]} [args.targetPaths] - the diff's changed files
 * @param {string} [args.baseDir]
 * @param {number} [args.maxTokens]
 * @param {string} [args.intro] - first line inside the block. Defaults to the
 *   code-audit framing. `/brainstorm` overrides it because a brainstorm has
 *   no diff to verify — telling the model to check one it was never given
 *   invites it to invent the diff.
 * @param {boolean} [args.plannedCodeAudit] - the reader is a code audit with a plan; throws with `intro`
 * @param {{auditBase?: string|null, workingTreeDirty?: boolean}} [args.fork] - the audit's base; present for any audit of a diff
 * @returns {{block:string, indexCount:number, inScopeCount:number, shownCount:number,
 *   omitted:{id:string,file:string,rank:number}[], tokensEst:number, degraded:boolean,
 *   stale:boolean, staleCount:number, noHashCount:number, unverifiedCount:number, hiddenLine:string|null, forkNote:string|null,
 *   uncoveredTargets:string[]}}
 */
export function getRequirementsContext({
  targetPaths = [], baseDir = process.cwd(), maxTokens = DEFAULT_MAX_TOKENS, intro, plannedCodeAudit = false, fork,
} = {}) {
  if (plannedCodeAudit && intro !== undefined) throw new Error('getRequirementsContext: plannedCodeAudit sets its own wording; it cannot be given an intro');
  const wording = intro ?? (plannedCodeAudit ? PLANNED_RUBRIC_INTRO : DEFAULT_RUBRIC_INTRO);
  const empty = {
    block: '', indexCount: 0, inScopeCount: 0, shownCount: 0, omitted: [], tokensEst: 0,
    degraded: true, stale: false, staleCount: 0, noHashCount: 0, unverifiedCount: 0, hiddenLine: null, forkNote: null, uncoveredTargets: [],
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

  // ── Coverage (audit R2-H2) ──
  const covered = new Set(ledger.coveredFiles || []);
  const uncoveredTargets = targets.filter((tp) => !covered.has(tp));

  // ── Freshness: which in-scope rules still describe the code they were read from ──
  const candidates = ledger.requirements.filter((r) => {
    const b = rankOf(r, targets, importedByTargets);
    return b && statusShown(r.status, b.rank, plannedCodeAudit);
  });
  const files = candidates.flatMap((r) => r.provenance.map((p) => p.file));
  let forkNote = null, unverifiedReason = '';
  let compared = null;   // Map file -> hash now, or null when nothing could be compared
  if (!candidates.length) compared = new Map();
  else if (fork) {
    const fp = resolveForkPoint({ baseDir, auditBase: fork.auditBase, workingTreeDirty: fork.workingTreeDirty });
    if (!fp.ok) unverifiedReason = fp.reason;
    else {
      forkNote = fp.note;
      const at = hashesAtCommit({ baseDir, commit: fp.forkSha, paths: files });
      if (at.ok) compared = at.hashes; else unverifiedReason = at.reason;
    }
  } else compared = hashesOnDisk({ baseDir, paths: files }).hashes;
  let fresh = [], staleCount = 0, noHashCount = 0, unverifiedCount = 0;
  if (compared) ({ fresh, staleCount, noHashCount } = partitionByFreshness({ rules: candidates, fileHashes: ledger.fileHashes || {}, current: compared }));
  else unverifiedCount = candidates.length;
  const hidden = hiddenLine({ staleCount, noHashCount, unverifiedCount, unverifiedReason });
  const stale = hidden !== null;

  const header = [];
  if (hidden) header.push(hidden);
  if (uncoveredTargets.length) header.push(`ℹ ${uncoveredTargets.length} target file(s) not yet extracted — rubric coverage is partial`);

  // Fixed text is reserved first, so the block can never pass `maxTokens`. The index is a count per kind only: its full form
  // listed the text of rules this block must hide (changed files, `needs-review`).
  const inScopeCount = fresh.length;
  const none = hidden ? '(none shown)\n' : '(none directly in scope)\n';
  const close = '</requirements_rubric>';
  const open = `<requirements_rubric>\n${wording}\n${header.length ? header.join('\n') + '\n' : ''}\n## In-scope invariants (enforce):\n`;
  const fixed = open + (inScopeCount ? '' : none) + close;
  const sel = selectRubric({ rules: fresh, targets, importedByTargets, budgetTokens: maxTokens, fixed, plannedCodeAudit });
  const body = open + (inScopeCount ? sel.section + sel.omittedText : none);

  // The count per kind goes last, and only when no in-scope rule was omitted and it fits.
  let idxSection = '';
  if (!sel.omitted.length) {
    const byKind = {};
    for (const r of index) { byKind[r.kind] = (byKind[r.kind] || 0) + 1; }
    const summary = `\n## Other invariants (${index.length} total, summarised — budget):\n`
      + Object.entries(byKind).map(([k, n]) => `- ${k}: ${n}`).join('\n') + '\n';
    idxSection = [summary, ''].find((t) => estimateTokens(body + t + close) <= maxTokens);
  }
  let block = body + idxSection + close;
  // Not even the frame fits, or rules were omitted and not even the short count did: a block that looks complete is worse than none.
  // Then nothing was shown, so every in-scope rule counts as omitted and the callers report it.
  const dropped = estimateTokens(block) > maxTokens || (sel.omitted.length > 0 && !sel.omittedText);
  if (dropped) block = '';

  return {
    block,
    indexCount: index.length,
    inScopeCount,
    shownCount: dropped ? 0 : sel.shown.length,
    omitted: dropped ? [...sel.shown.map(({ id, file, rank }) => ({ id, file, rank })), ...sel.omitted] : sel.omitted,
    tokensEst: estimateTokens(block),
    degraded: false,
    stale, staleCount, noHashCount, unverifiedCount, hiddenLine: hidden, forkNote,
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
