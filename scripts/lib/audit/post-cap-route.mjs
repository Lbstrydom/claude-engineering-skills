/**
 * @fileoverview Post-cap audit-delta routing: the consumer-owned opt-in and the decision that turns "commits landed
 * after a capped audit" into one `audit-delta.mjs` run. Plan: docs/plans/post-cap-audit-delta-routing.md.
 *
 * The policy is `.audit-loop/post-cap-delta.json` (`{"enabled": true}`): consumer-owned, OFF by default. A missing file
 * is off; an unreadable or invalid file is ALSO off and says why (fail closed, never silent). This module routes; it
 * never lifts a cap and never makes a refused delta pass. Stopping at the cap, and every delta exit other than a PASS
 * (or nothing-after-the-audit), stay human calls. The delta audit itself runs on GPT (`openai-audit.mjs`, `latest-gpt`);
 * nothing here adds a Claude reviewer or a final-gate pass to that path.
 *
 * `decidePostCapRoute` is pure: the caller gathers git and result-file facts ({@link gatherPostCapFacts}).
 *
 * @module scripts/lib/audit/post-cap-route
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';

/** Repo-relative path of the opt-in. Consumer-owned: no sync list names it. */
export const POST_CAP_DELTA_CONFIG = '.audit-loop/post-cap-delta.json';

// `enabled` is REQUIRED: `{}` is an error, never a silent "off" that reads like a decision.
const PolicySchema = z.strictObject({ _description: z.string().optional(), enabled: z.boolean() });

const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The repo root: `git rev-parse --show-toplevel` from `cwd`, else `cwd` itself. One answer for the card, the CLI and the marker. */
export function resolveRepoRoot(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd;
  } catch { return cwd; }
}

/**
 * @param {{root: string}} o
 * @returns {{enabled: boolean, source: 'absent'|'config'|'invalid', error?: string}}
 */
export function readPostCapPolicy({ root }) {
  let text;
  try { text = fs.readFileSync(path.join(root, POST_CAP_DELTA_CONFIG), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { enabled: false, source: 'absent' };
    return { enabled: false, source: 'invalid', error: `cannot read ${POST_CAP_DELTA_CONFIG} (${e.code ?? e.message})` };
  }
  let json;
  try { json = JSON.parse(text); } catch (e) { return { enabled: false, source: 'invalid', error: `${POST_CAP_DELTA_CONFIG} is not valid JSON (${e.message})` }; }
  const parsed = PolicySchema.safeParse(json);
  if (!parsed.success) return { enabled: false, source: 'invalid', error: `${POST_CAP_DELTA_CONFIG}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}` };
  return { enabled: parsed.data.enabled, source: 'config' };
}

/**
 * Pure. `evidence` is the parsed `.audit/last-audit-run.json` (or null); `facts` is {@link gatherPostCapFacts}'s answer.
 * @returns {{action: 'off'|'unresolved'|'no-evidence'|'foreign-evidence'|'nothing'|'delta', code: string, reason: string, from?: string}}
 */
export function decidePostCapRoute({ policy, evidence, facts }) {
  if (!policy?.enabled) {
    return policy?.source === 'invalid'
      ? { action: 'off', code: 'POLICY_INVALID', reason: `post-cap delta routing is OFF: ${policy.error}` }
      : { action: 'off', code: 'NOT_OPTED_IN', reason: `post-cap delta routing is off for this repo (opt in: ${POST_CAP_DELTA_CONFIG} {"enabled": true}): commits after the stop are a human call` };
  }
  const f = facts ?? {};
  if (!f.headSha || !f.headTree || !f.branch) return { action: 'unresolved', code: 'UNRESOLVED_GIT_STATE', reason: 'cannot resolve HEAD, its tree or the branch (a detached HEAD cannot be bound to the audit): a human call' };
  if (!f.sidRunId || !f.sidAuditedSha) return { action: 'unresolved', code: 'NO_SID_RESULT', reason: 'no round result with a run id and audited sha was found for --sid: a human call' };
  if (!evidence || typeof evidence.auditedSha !== 'string' || !evidence.auditedSha) return { action: 'no-evidence', code: 'NO_AUDIT_EVIDENCE', reason: 'no gate-evidence marker (.audit/last-audit-run.json) names an audited sha' };
  if (evidence.runId !== f.sidRunId || evidence.auditedSha !== f.sidAuditedSha) {
    return { action: 'foreign-evidence', code: 'EVIDENCE_RUN_MISMATCH', reason: 'the gate-evidence marker is not the capped audit\'s (run id or audited sha differs from the --sid result): a later audit overwrote it' };
  }
  if (evidence.auditedBranch !== f.branch) {
    return { action: 'foreign-evidence', code: 'EVIDENCE_BRANCH_MISMATCH', reason: `the audit ran on ${evidence.auditedBranch ?? '(detached)'}, the checkout is on ${f.branch}` };
  }
  if (f.headSha === evidence.auditedSha && f.headTree === evidence.auditedTree) {
    return { action: 'nothing', code: 'NOTHING_AFTER_AUDIT', reason: 'HEAD is the audited commit: nothing landed after the audit' };
  }
  return { action: 'delta', code: 'DELTA', reason: 'commits landed after the audited sha', from: evidence.auditedSha };
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The last round result of `sid` (a capped round writes none, so this is the last round that RAN). */
function latestSidResult(auditDir, sid) {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(auditDir); } catch { return null; }
  const re = new RegExp(`^${sid.replace(/[.]/g, '\\.')}-r(\\d+)-result\\.json$`);
  for (const n of names) {
    const m = re.exec(n);
    if (m && (!best || Number(m[1]) > best.round)) best = { round: Number(m[1]), file: n };
  }
  if (!best) return null;
  try { return JSON.parse(fs.readFileSync(path.join(auditDir, best.file), 'utf8')); } catch { return null; }
}

/** IO half: git facts + the SID's last round result. Any failure leaves the fact null (decide → unresolved). */
export function gatherPostCapFacts({ root, sid }) {
  const facts = { headSha: null, headTree: null, branch: null, sidRunId: null, sidAuditedSha: null };
  try { facts.headSha = git(root, ['rev-parse', 'HEAD']); facts.headTree = git(root, ['rev-parse', 'HEAD^{tree}']); } catch { /* null */ }
  try { facts.branch = git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) || null; } catch { /* detached */ }
  if (typeof sid === 'string' && SID_RE.test(sid)) {
    const r = latestSidResult(path.join(root, '.audit'), sid);
    if (typeof r?._cloudRunId === 'string' && typeof r?._auditedSha === 'string') { facts.sidRunId = r._cloudRunId; facts.sidAuditedSha = r._auditedSha; }
  }
  return facts;
}

/** Card lines for the structural-or-stop card (code mode). Text owned here, not in the card renderer. */
export function renderPostCapCardLines(policy) {
  if (policy?.enabled) {
    return ['After a STOP: commits after the audited sha → node scripts/audit-delta.mjs --post-cap --sid "$SID" --plan "$PLAN_FILE"; paste the Audit-Delta: line in the PR body. Anything it refuses or cannot measure (exit 1, 2, 3, 5) is a human call.'];
  }
  if (policy?.source === 'invalid') return [`After a STOP: post-cap delta routing UNREADABLE (${policy.error}) — treated as OFF; commits after the stop are a human call.`];
  return [`After a STOP: post-cap delta routing is OFF for this repo (opt in: ${POST_CAP_DELTA_CONFIG} {"enabled": true}); commits after the stop are a human call.`];
}

const ROUTE_EXIT = Object.freeze({ off: 2, 'foreign-evidence': 2, unresolved: 1, 'no-evidence': 1, nothing: 0 });

/** A non-delta decision → the CLI's envelope and exit code. */
export function routeEnvelope(decision) {
  const exitCode = ROUTE_EXIT[decision.action];
  return { exitCode, envelope: { ok: decision.action === 'nothing', code: decision.code, note: decision.reason }, stderr: [decision.reason] };
}

/**
 * A `runDelta` outcome → what the CLI prints and exits with. One mapping for the manual and the post-cap path; the
 * `Audit-Delta:` note reaches stderr only when the outcome carries one (a PASS).
 */
export function mapDeltaOutcome(out) {
  const stderr = [];
  if (out.note) stderr.push(out.note);
  if (out.refusals) for (const x of out.refusals) stderr.push(`audit-delta: REFUSED ${x.code}: ${x.detail}${x.paths ? ` [${x.paths.join(', ')}]` : ''}`);
  return { exitCode: out.exitCode, envelope: { ok: out.code === 'PASS' || out.code === 'ELIGIBLE', ...out }, stderr };
}
