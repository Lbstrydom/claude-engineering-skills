/**
 * @fileoverview The IO half of the delta audit (`scripts/audit-delta.mjs`): reads the git facts and the parent
 * audit's evidence, asks {@link evaluateDelta}, and ONLY IF it is eligible spends one scoped audit over the
 * post-audit diff. A refusal calls nothing and writes nothing. Only a `PASS` writes `.audit/delta-<head12>.json`.
 *
 * **Parent evidence** is either the gate-evidence marker the audit wrote for exactly `from`
 * (`.audit/last-audit-run.json`, {@link GATE_EVIDENCE_RELPATH}) or a prior delta record whose head IS `from`
 * (a chain; depth and cumulative lines carry). Local files are provenance, necessary not sufficient: the cited note
 * names the run id and both shas so a coordinator can check the store and the PR head.
 *
 * Exit codes: 0 PASS (or ELIGIBLE under check-only) · 1 cannot run · 2 REFUSED, a full round is required ·
 * 3 UNMEASURED (the audit was incomplete) · 5 FAIL (findings). 2 and 5 are never a pass.
 *
 * @module scripts/lib/audit/delta-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GATE_EVIDENCE_RELPATH } from './gate-evidence.mjs';
import { buildDeltaRecord, deltaVerdict, evaluateDelta, formatDeltaNote } from './delta-verify.mjs';

const EXIT = Object.freeze({ PASS: 0, ELIGIBLE: 0, ERROR: 1, REFUSED: 2, UNMEASURED: 3, FAIL: 5 });

const defaultGit = (root) => (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/** `git diff --numstat -M` rows -> [{path, oldPath?, added, deleted}] (binary '-' counts become null). */
function parseNumstat(out) {
  return lines(out).map((row) => {
    const [a, d, ...rest] = row.split('\t');
    const spec = rest.join('\t');
    const m = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(spec);
    const arrow = / => /.exec(spec);
    let p = spec; let oldPath;
    if (m) { p = `${m[1]}${m[3]}${m[4]}`.replace(/\/\//g, '/'); oldPath = `${m[1]}${m[2]}${m[4]}`.replace(/\/\//g, '/'); }
    else if (arrow) { [oldPath, p] = spec.split(' => '); }
    const n = (v) => (v === '-' ? null : Number(v));
    return { path: p, ...(oldPath ? { oldPath } : {}), added: n(a), deleted: n(d) };
  });
}

/**
 * @param {{root: string, from: string, head?: string, planFile?: string, base?: string, allowNewFiles?: string|null,
 *   checkOnly?: boolean, sid?: string, io?: {git?: Function, runAudit?: Function, nowIso?: string}}} o
 * @returns {Promise<{code: string, exitCode: number, refusals?: object[], note?: string, record?: object, verdict?: object, summary?: object, error?: string}>}
 */
export async function runDelta({ root, from, head = 'HEAD', planFile, base = 'origin/main', allowNewFiles = null, checkOnly = false, sid, io = {} }) {
  const git = io.git ?? defaultGit(root);
  const err = (error) => ({ code: 'ERROR', exitCode: EXIT.ERROR, error });
  let fromSha; let headSha; let headTree;
  try {
    fromSha = git(['rev-parse', '--verify', `${from}^{commit}`]);
    headSha = git(['rev-parse', '--verify', `${head}^{commit}`]);
    headTree = git(['rev-parse', `${headSha}^{tree}`]);
  } catch (e) { return err(`cannot resolve --from/--head: ${String(e.stderr ?? e.message).trim()}`); }

  let isAncestor = true;
  try { git(['merge-base', '--is-ancestor', fromSha, headSha]); } catch { isAncestor = false; }
  const mergeCommits = isAncestor ? lines(git(['rev-list', '--merges', `${fromSha}..${headSha}`])).length : 0;
  const files = isAncestor ? parseNumstat(git(['diff', '--numstat', '-M', fromSha, headSha])) : [];

  let parent = null;
  const chain = readJson(path.join(root, '.audit', `delta-${fromSha.slice(0, 12)}.json`));
  if (chain?.kind === 'audit-delta/v1' && chain.headSha === fromSha) {
    parent = { auditedSha: fromSha, runId: chain.parent.runId, auditedFiles: chain.auditedFiles, depth: chain.depth, cumulativeLines: chain.cumulativeLines };
  } else {
    const ev = readJson(path.join(root, GATE_EVIDENCE_RELPATH));
    if (ev?.runId && ev.auditedSha === fromSha) {
      let scope = [];
      try { scope = lines(git(['diff', '--name-only', `${git(['merge-base', base, fromSha])}`, fromSha])); } catch { scope = null; }
      if (scope === null) return err(`cannot derive the original audit scope: no merge-base of ${base} and ${fromSha.slice(0, 12)} (pass --base)`);
      parent = { auditedSha: fromSha, runId: ev.runId, auditedFiles: scope, depth: 0, cumulativeLines: 0 };
    }
  }

  const evaluation = evaluateDelta({ parent, range: { from: fromSha, isAncestor, mergeCommits, files }, options: { allowNewFiles } });
  if (!evaluation.eligible) return { code: 'REFUSED', exitCode: EXIT.REFUSED, refusals: evaluation.refusals, summary: evaluation.summary };
  if (checkOnly) return { code: 'ELIGIBLE', exitCode: EXIT.ELIGIBLE, summary: evaluation.summary };
  if (!planFile) return err('--plan <file> is required to run the audit');

  const auditDir = path.join(root, '.audit');
  fs.mkdirSync(auditDir, { recursive: true });
  const dsid = sid ?? `audit-delta-${headSha.slice(0, 8)}-${Date.now()}`;
  const patchFile = path.join(auditDir, `${dsid}-delta.patch`);
  fs.writeFileSync(patchFile, `${git(['diff', fromSha, headSha])}\n`);
  const changed = files.map((f) => f.path);
  const { result } = await io.runAudit({ planFile, patchFile, changed, sid: dsid, resultFile: path.join(auditDir, `${dsid}-r1-result.json`) });

  const verdict = deltaVerdict(result);
  if (verdict.verdict !== 'PASS') {
    const code = verdict.verdict === 'FAIL' ? 'FAIL' : 'UNMEASURED';
    return { code, exitCode: EXIT[code], verdict, summary: evaluation.summary };
  }
  const record = buildDeltaRecord({ parent, headSha, headTree, evaluation, verdict, nowIso: io.nowIso, sid: dsid });
  fs.writeFileSync(path.join(auditDir, `delta-${headSha.slice(0, 12)}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return { code: 'PASS', exitCode: EXIT.PASS, record, note: formatDeltaNote(record), verdict, summary: evaluation.summary };
}
