/**
 * @fileoverview The IO half of the delta audit (`scripts/audit-delta.mjs`): reads the git facts and the parent
 * audit's evidence, asks {@link evaluateDelta}, and ONLY IF it is eligible spends one scoped audit over the
 * post-audit diff. A refusal calls nothing and writes nothing. Only a `PASS` writes
 * `.audit/delta-<from12>-<head12>.json`.
 *
 * **Parent evidence** is either the gate-evidence marker the audit wrote for exactly `from`
 * (`.audit/last-audit-run.json`, {@link GATE_EVIDENCE_RELPATH}), validated as its writer's contract (a run id of the
 * right shape, a parseable time, and an `auditedTree` that IS `from`'s git tree), or a prior delta record whose head IS
 * `from` (a chain). The original SCOPE comes from the parent audit's own result (`_diffBase` of the result carrying that
 * run id), never from a caller's guess; with no such result an explicit `--base` is required. Local files are
 * provenance, necessary not sufficient: the cited note names the run id and both shas so a coordinator can check them.
 *
 * **The audit reads THIS checkout**, so the head must be the checked-out HEAD of a clean tree, before and after; the
 * result must carry `_auditedSha`/`_auditedTree` equal to the head being recorded, and the audit must exit 0 and write a
 * result file that this invocation created (a unique path, removed first). Chain records are immutable and keyed by
 * parent AND head; the lookup takes the most conservative one (deepest, largest cumulative) so a second path to the same
 * head cannot reset the depth.
 *
 * Exit codes: 0 PASS (or ELIGIBLE under check-only) · 1 cannot run · 2 REFUSED, a full round is required ·
 * 3 UNMEASURED (the audit was incomplete) · 5 FAIL (findings). 2 and 5 are never a pass.
 *
 * @module scripts/lib/audit/delta-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFileSync } from '../file-io.mjs';
import { execFileSync } from '../child-process.mjs';
import { GATE_EVIDENCE_RELPATH } from './gate-evidence.mjs';
import { RUN_ID_RE } from '../commit-trailers.mjs';
import { DELTA_LIMITS, buildDeltaRecord, deltaVerdict, evaluateDelta, formatDeltaNote } from './delta-verify.mjs';

const EXIT = Object.freeze({ PASS: 0, ELIGIBLE: 0, ERROR: 1, REFUSED: 2, UNMEASURED: 3, FAIL: 5 });

const defaultGit = (root) => (args, opts = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024 });
// @duplicate-justification: target=scripts/setup-permissions.mjs:readJson reason=that helper is private to an unrelated CLI; a shared reader would couple the audit path to it
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/**
 * `git diff --numstat -z -M` -> [{path, oldPath?, added, deleted}]. NUL-delimited, so a name holding ' => ', a tab or
 * non-ASCII bytes is exact. A rename record is `added\tdeleted\t\0old\0new\0`; binary counts ('-') become null.
 * @param {string} out
 */
export function parseNumstatZ(out) {
  const parts = out.split('\0');
  const rows = [];
  for (let i = 0; i < parts.length; i += 1) {
    const head = parts[i];
    if (!head) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!m) throw new Error(`unparseable numstat record: ${JSON.stringify(head.slice(0, 80))}`);
    const n = (v) => (v === '-' ? null : Number(v));
    if (m[3] === '') { rows.push({ path: parts[i + 2], oldPath: parts[i + 1], added: n(m[1]), deleted: n(m[2]) }); i += 2; }
    else rows.push({ path: m[3], added: n(m[1]), deleted: n(m[2]) });
  }
  return rows;
}

/** Find the parent audit's own result (by run id) to read the base it actually diffed against. */
function parentScopeBase(auditDir, runId) {
  let names = [];
  try { names = fs.readdirSync(auditDir).filter((f) => f.endsWith('-result.json')); } catch { return null; }
  for (const n of names) {
    const r = readJson(path.join(auditDir, n));
    if (r?._cloudRunId === runId && typeof r._diffBase === 'string' && r._diffBase) return r._diffBase;
  }
  return null;
}

/** A chain record is parent evidence only if it is a complete PASS record: anything partial is ignored, never defaulted. */
function validChainRecord(r, treeOfHead) {
  return r?.kind === 'audit-delta/v1' && r.verdict?.verdict === 'PASS' && /^[0-9a-f]{40}$/.test(String(r.headSha))
    && r.headTree === treeOfHead && /^[0-9a-f]{40}$/.test(String(r.parent?.auditedSha))
    && RUN_ID_RE.test(String(r.parent?.runId ?? '')) && Number.isInteger(r.depth) && r.depth >= 1
    && Number.isFinite(r.cumulativeLines) && r.cumulativeLines >= 0 && Array.isArray(r.auditedFiles);
}

/** The most conservative chain record whose head IS `from`: deepest, then largest cumulative. */
function chainRecord(auditDir, from, fromTree) {
  let names = [];
  try { names = fs.readdirSync(auditDir).filter((f) => /^delta-[0-9a-f]{12}-[0-9a-f]{12}\.json$/.test(f)); } catch { return null; }
  const recs = names.map((n) => readJson(path.join(auditDir, n))).filter((r) => validChainRecord(r, fromTree) && r.headSha === from);
  recs.sort((a, b) => (b.depth - a.depth) || (b.cumulativeLines - a.cumulativeLines));
  return recs[0] ?? null;
}

/**
 * @param {{root: string, from: string, head?: string, planFile?: string, base?: string|null, allowNewFiles?: string|null,
 *   checkOnly?: boolean, io?: {git?: Function, runAudit?: Function, nowIso?: string}}} o
 * @returns {Promise<{code: string, exitCode: number, refusals?: object[], note?: string, record?: object, verdict?: object, summary?: object, error?: string}>}
 */
export async function runDelta({ root, from, head = 'HEAD', planFile, base = null, allowNewFiles = null, checkOnly = false, expectRunId = null, io = {} }) {
  const git = (io.git ?? defaultGit(root));
  const err = (error) => ({ code: 'ERROR', exitCode: EXIT.ERROR, error });
  let fromSha; let headSha; let headTree; let fromTree;
  try {
    fromSha = git(['rev-parse', '--verify', `${from}^{commit}`]).trim();
    headSha = git(['rev-parse', '--verify', `${head}^{commit}`]).trim();
    headTree = git(['rev-parse', `${headSha}^{tree}`]).trim();
    fromTree = git(['rev-parse', `${fromSha}^{tree}`]).trim();
  } catch (e) { return err(`cannot resolve --from/--head: ${String(e.stderr ?? e.message).trim()}`); }

  // The audit reads the working tree, so the recorded head must BE the checked-out HEAD of a clean tree.
  const checkout = () => {
    try { return { sha: git(['rev-parse', 'HEAD']).trim(), dirty: git(['status', '--porcelain']).trim() !== '' }; } catch { return null; }
  };
  // skip-worktree / assume-unchanged hide edits from `git status`: refuse rather than trust a clean read.
  const hidden = (() => { try { return lines(git(['ls-files', '-v'])).some((l) => /^[a-zS] /.test(l)); } catch { return true; } })();
  if (hidden) return err('the index marks files skip-worktree or assume-unchanged: a clean `git status` cannot be trusted, clear them (git update-index --no-skip-worktree / --no-assume-unchanged)');
  const co = checkout();
  if (!co) return err('cannot read the checkout state');
  if (co.sha !== headSha) return err(`--head ${headSha.slice(0, 12)} is not the checked-out HEAD ${co.sha.slice(0, 12)}: the audit reads the working tree, check the head out first`);
  if (co.dirty && !checkOnly) return err('the working tree is not clean: the audit would read uncommitted bytes, not the head being recorded');

  let isAncestor = true;
  try { git(['merge-base', '--is-ancestor', fromSha, headSha]); } catch { isAncestor = false; }
  const mergeCommits = isAncestor ? lines(git(['rev-list', '--merges', `${fromSha}..${headSha}`])).length : 0;
  let files = []; let patchBytes = 0; let patch = '';
  if (isAncestor) {
    try { files = parseNumstatZ(git(['diff', '--numstat', '-z', '-M', fromSha, headSha])); } catch (e) { return err(`cannot read the delta: ${e.message}`); }
    try { patch = git(['diff', fromSha, headSha], { maxBuffer: DELTA_LIMITS.maxPatchBytes + 1 }); patchBytes = Buffer.byteLength(patch); } catch { patchBytes = Infinity; }
  }

  const auditDir = path.join(root, '.audit');
  let parent = null; let scopeInfo = null;
  const chain = chainRecord(auditDir, fromSha, fromTree);
  // A chain record carries its ROOT audit's run id: `expectRunId` pins it too, or a delta of an older audit could be extended.
  // A chain of ANOTHER run is not this caller's parent, but it does not make the head unaudited: fall through to the marker.
  if (chain && (expectRunId === null || chain.parent.runId === expectRunId)) {
    scopeInfo = chain.scope ?? null; // the chain inherits its root audit's scope attestation
    parent = { auditedSha: fromSha, runId: chain.parent.runId, auditedFiles: chain.auditedFiles, depth: chain.depth, cumulativeLines: chain.cumulativeLines };
  } else {
    const ev = readJson(path.join(root, GATE_EVIDENCE_RELPATH));
    // `expectRunId` (post-cap routing) pins the parent to the run its caller already checked: a marker replaced between that
    // check and this read is refused, never extended.
    const valid = ev && (expectRunId === null || ev.runId === expectRunId) && RUN_ID_RE.test(String(ev.runId ?? '')) && Number.isFinite(Date.parse(ev.ts)) && ev.auditedSha === fromSha
      && typeof ev.auditedTree === 'string' && ev.auditedTree === fromTree
      && Object.hasOwn(ev, 'auditedBranch') && (ev.auditedBranch === null || (typeof ev.auditedBranch === 'string' && ev.auditedBranch.trim() !== ''));
    if (valid) {
      const recorded = parentScopeBase(auditDir, ev.runId);
      const sameCommit = (x, y) => { try { return git(['rev-parse', '--verify', `${x}^{commit}`]).trim() === git(['rev-parse', '--verify', `${y}^{commit}`]).trim(); } catch { return false; } };
      if (recorded && base && !sameCommit(recorded, base)) return err(`--base ${base} disagrees with the base the parent audit recorded (${recorded.slice(0, 12)})`);
      const scopeBase = recorded ?? base;
      if (!scopeBase) return err('the original audit scope cannot be derived: the parent audit result is not on disk; pass --base <the base that audit diffed against>');
      // A moving ref is not the audit's base: resolve it to a commit, require it to be an ancestor of the audited sha's
      // history (via merge-base), and diff from THAT, so later commits to the base cannot widen the scope.
      let scope;
      try {
        const baseSha = git(['rev-parse', '--verify', `${scopeBase}^{commit}`]).trim();
        // The base must be an ancestor of the audited sha, whatever it is spelled as: a merge-base would silently swap in an
        // OLDER commit and widen the scope. A branch that moved: pass its fork point, `git merge-base <ref> <from>`.
        try { git(['merge-base', '--is-ancestor', baseSha, fromSha]); } catch { return err(`--base ${scopeBase} is not an ancestor of the audited sha ${fromSha.slice(0, 12)}; pass its fork point: git merge-base ${scopeBase} ${fromSha.slice(0, 12)}`); }
        scope = git(['diff', '--name-only', '-z', baseSha, fromSha]).split('\0').filter(Boolean);
        scopeInfo = { base: baseSha, source: recorded ? 'parent-result' : 'caller-base' };
      } catch { return err(`cannot derive the original audit scope from base ${scopeBase}`); }
      parent = { auditedSha: fromSha, runId: ev.runId, auditedFiles: scope, depth: 0, cumulativeLines: 0 };
    }
  }

  const evaluation = evaluateDelta({ parent, range: { from: fromSha, isAncestor, mergeCommits, files, patchBytes }, options: { allowNewFiles } });
  if (!evaluation.eligible) return { code: 'REFUSED', exitCode: EXIT.REFUSED, refusals: evaluation.refusals, summary: evaluation.summary };
  if (checkOnly) return { code: 'ELIGIBLE', exitCode: EXIT.ELIGIBLE, summary: evaluation.summary };
  if (!planFile) return err('--plan <file> is required to run the audit');

  fs.mkdirSync(auditDir, { recursive: true });
  const recFile = path.join(auditDir, `delta-${fromSha.slice(0, 12)}-${headSha.slice(0, 12)}.json`);
  const expected = { headSha, headTree, parentSha: fromSha, runId: parent.runId, depth: parent.depth + 1, cumulativeLines: parent.cumulativeLines + evaluation.summary.changedLines, allowReason: evaluation.summary.allowReason ?? null, scopeBase: scopeInfo?.base ?? null };
  const sameRecord = (r) => r?.kind === 'audit-delta/v1' && r.verdict?.verdict === 'PASS' && r.headSha === expected.headSha && r.headTree === expected.headTree && r.parent?.auditedSha === expected.parentSha
    && r.parent?.runId === expected.runId && r.depth === expected.depth && r.cumulativeLines === expected.cumulativeLines && (r.allowReason ?? null) === expected.allowReason && (r.scope?.base ?? null) === expected.scopeBase;
  const settle = () => {
    const existing = readJson(recFile);
    if (sameRecord(existing)) return { code: 'PASS', exitCode: EXIT.PASS, record: existing, note: formatDeltaNote(existing), verdict: existing.verdict, summary: evaluation.summary, reused: true };
    if (fs.existsSync(recFile)) return err(`${path.relative(root, recFile)} already exists, is unreadable or conflicts with the current parent evidence; inspect it, do not overwrite (no audit was bought)`);
    return null;
  };
  const early = settle();
  if (early) return early;
  // One audit per range at a time: a second concurrent invocation would buy the same audit twice.
  const lockFile = `${recFile}.lock`;
  try { fs.closeSync(fs.openSync(lockFile, 'wx')); } catch (e) { if (e.code === 'EEXIST') return err(`another delta audit of this range is running (${path.relative(root, lockFile)}); if it is stale, remove it`); throw e; }
  try {
    const late = settle(); // another invocation may have published while this one waited for the lock
    if (late) return late;
    return await auditAndRecord();
  } finally { try { fs.rmSync(lockFile, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); } catch { /* a stale lock is named in the next refusal */ } }

  async function auditAndRecord() {
  // The session id is ALWAYS generated here, never caller-chosen: a chosen one could name another audit's patch or result.
  const dsid = `audit-delta-${headSha.slice(0, 8)}-${randomUUID()}`;
  const patchFile = path.join(auditDir, `${dsid}-delta.patch`);
  const resultFile = path.join(auditDir, `${dsid}-r1-result.json`);
  // Belt and braces over a 122-bit random id: never overwrite or delete a path this invocation did not create.
  if (fs.existsSync(resultFile) || fs.existsSync(patchFile)) return err(`${path.relative(root, resultFile)} or its patch already exists; it is not this invocation's and is left untouched`);
  atomicWriteFileSync(patchFile, `${patch}\n`);
  // The audit CLI overwrites the gate-evidence marker even on a failing run; the parent's marker is the evidence a retry
  // starts from, so it is restored whatever the outcome.
  const markerFile = path.join(root, GATE_EVIDENCE_RELPATH);
  let markerBefore = null; // null = no marker existed (ENOENT); any other read failure is an error, never 'absent'
  try { markerBefore = fs.readFileSync(markerFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return err(`cannot snapshot the parent gate-evidence marker (${e.code ?? e.message}): refusing to run an audit that would overwrite it`); }
  let audited; let restoreError = null; let auditError = null;
  try { audited = await io.runAudit({ planFile, patchFile, changed: files.map((f) => f.path), sid: dsid, resultFile }); } catch (e) { auditError = e; } finally {
    try { if (markerBefore === null) fs.rmSync(markerFile, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); else atomicWriteFileSync(markerFile, markerBefore); } catch (e) { restoreError = e; }
  }
  if (restoreError) return err(`${auditError ? `the audit threw (${auditError.message}) AND ` : ''}the parent gate-evidence marker could not be restored (${restoreError.code ?? restoreError.message}); no record was written: restore ${GATE_EVIDENCE_RELPATH} from the parent audit before retrying`);
  if (auditError) throw auditError;
  const { result, status } = audited;

  const after = checkout();
  let verdict;
  if (status !== 0) verdict = { verdict: 'UNMEASURED', high: 0, medium: 0, low: 0, reason: `the audit exited ${status}` };
  else if (!after || after.sha !== headSha || after.dirty) verdict = { verdict: 'UNMEASURED', high: 0, medium: 0, low: 0, reason: 'the checkout changed while the audit ran' };
  else verdict = deltaVerdict(result, { headSha, headTree });
  if (verdict.verdict !== 'PASS') {
    const code = verdict.verdict === 'FAIL' ? 'FAIL' : 'UNMEASURED';
    return { code, exitCode: EXIT[code], verdict, summary: evaluation.summary };
  }
  const record = buildDeltaRecord({ parent, headSha, headTree, evaluation, verdict, nowIso: io.nowIso, sid: dsid, scope: scopeInfo });
  let final = record;
  try { atomicWriteFileSync(recFile, `${JSON.stringify(record, null, 2)}\n`, { exclusive: true }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    // Immutable: an existing record for this exact parent..head is reported as it is, or the conflict is refused.
    const prior = readJson(recFile);
    const same = sameRecord(prior);
    if (!same) return err(`${path.relative(root, recFile)} already exists and is unreadable or conflicts with this run; inspect it, do not overwrite`);
    final = prior;
  }
  return { code: 'PASS', exitCode: EXIT.PASS, record: final, note: formatDeltaNote(final), verdict, summary: evaluation.summary };
  }
}
