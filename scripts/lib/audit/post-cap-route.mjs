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
import { execFileSync } from '../child-process.mjs';
import { z } from 'zod';
import { RUN_ID_RE } from '../commit-trailers.mjs';
import { AUDIT_ROUND_CAPS } from './round-cap.mjs';

/** Repo-relative path of the opt-in. Consumer-owned: no sync list names it. */
export const POST_CAP_DELTA_CONFIG = '.audit-loop/post-cap-delta.json';

// `enabled` is REQUIRED: `{}` is an error, never a silent "off" that reads like a decision.
const PolicySchema = z.strictObject({ _description: z.string().optional(), enabled: z.boolean() });

/** A policy file is a few bytes; refuse anything larger rather than read it whole (M1). */
const MAX_POLICY_BYTES = 16 * 1024;
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Read a small config-like file without blocking or buffering without bound: it is `stat`ed BEFORE it is opened (opening a
 * FIFO for reading blocks until a writer appears), must be a regular file, and the read itself is capped. ENOENT is thrown
 * to the caller (an absent file is its own answer).
 * @returns {{text: string}|{error: string}}
 */
export function readSmallRegularFile(file, maxBytes) {
  const st = fs.statSync(file);
  if (!st.isFile()) return { error: 'is not a regular file' };
  if (st.size > maxBytes) return { error: `is ${st.size} bytes (limit ${maxBytes})` };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(maxBytes + 1); // a file that grew since stat is still capped
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return n > maxBytes ? { error: `is over the ${maxBytes}-byte limit` } : { text: buf.toString('utf8', 0, n) };
  } finally { fs.closeSync(fd); }
}

/** The gate-evidence marker, bounded the same way; null when absent or unusable (the decision then says no-evidence). */
export function readEvidenceMarker(file) {
  try {
    const r = readSmallRegularFile(file, 64 * 1024);
    return r.error ? null : JSON.parse(r.text);
  } catch { return null; }
}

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
  try {
    const read = readSmallRegularFile(path.join(root, POST_CAP_DELTA_CONFIG), MAX_POLICY_BYTES);
    if (read.error) return { enabled: false, source: 'invalid', error: `${POST_CAP_DELTA_CONFIG} ${read.error}` };
    text = read.text;
  } catch (e) {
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
 * @returns {{action: 'off'|'unresolved'|'no-evidence'|'foreign-evidence'|'not-capped'|'nothing'|'delta', code: string, reason: string, from?: string}}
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
  // The same shape `runDelta` demands of a parent marker, checked HERE too so the nothing-after-audit shortcut never trusts a
  // marker the delta path would refuse (R1 H1/H3).
  const wellFormed = evidence && RUN_ID_RE.test(String(evidence.runId ?? '')) && Number.isFinite(Date.parse(evidence.ts))
    && /^[0-9a-f]{40}$/.test(String(evidence.auditedSha ?? '')) && typeof evidence.auditedTree === 'string' && evidence.auditedTree !== ''
    && Object.hasOwn(evidence, 'auditedBranch') && (evidence.auditedBranch === null || (typeof evidence.auditedBranch === 'string' && evidence.auditedBranch.trim() !== ''));
  if (!wellFormed) return { action: 'no-evidence', code: 'NO_AUDIT_EVIDENCE', reason: 'no well-formed gate-evidence marker (.audit/last-audit-run.json) names an audited sha, tree, run id and time' };
  if (evidence.runId !== f.sidRunId || evidence.auditedSha !== f.sidAuditedSha) {
    return { action: 'foreign-evidence', code: 'EVIDENCE_RUN_MISMATCH', reason: 'the gate-evidence marker is not the capped audit\'s (run id or audited sha differs from the --sid result): a later audit overwrote it' };
  }
  if (evidence.auditedBranch !== f.branch) {
    return { action: 'foreign-evidence', code: 'EVIDENCE_BRANCH_MISMATCH', reason: `the audit ran on ${evidence.auditedBranch ?? '(detached)'}, the checkout is on ${f.branch}` };
  }
  // The route is for a STOPPED audit (R1 H4): a capped code round writes a structural card, a blocked final gate a round-2 result.
  if (!f.capped) return { action: 'not-capped', code: 'NOT_AT_CAP', reason: 'no evidence this audit is stopped at a cap (no unanswered round-7+ structural card, no blocked round-2 final-gate result for --sid): run another round, or a human call' };
  if (f.headSha === evidence.auditedSha && f.headTree === evidence.auditedTree) {
    return { action: 'nothing', code: 'NOTHING_AFTER_AUDIT', reason: 'HEAD is the audited commit: nothing landed after the audit' };
  }
  return { action: 'delta', code: 'DELTA', reason: 'commits landed after the audited sha', from: evidence.auditedSha, runId: evidence.runId };
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The last round result of `sid` (a capped round writes none, so this is the last round that RAN). */
function latestSidResult(auditDir, sid) {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(auditDir); } catch { return null; }
  const prefix = `${sid}-r`;
  const suffix = '-result.json';
  for (const n of names) {
    if (!n.startsWith(prefix) || !n.endsWith(suffix)) continue;
    const round = n.slice(prefix.length, n.length - suffix.length);
    if (/^[0-9]+$/.test(round) && (!best || Number(round) > best.round)) best = { round: Number(round), file: n };
  }
  if (!best) return null;
  try { return JSON.parse(fs.readFileSync(path.join(auditDir, best.file), 'utf8')); } catch { return null; }
}

/**
 * Did this audit STOP? Two shapes, each checked for being the CURRENT state, not a leftover:
 * a refused code round leaves a structural card for round N > the soft cap and NO result for N (a later result means a
 * CONTINUE ran it); a final gate that stopped leaves a round-2 result whose `gateDisposition` is `blocked`.
 */
function sidStoppedAtCap(auditDir, sid) {
  let names = [];
  try { names = fs.readdirSync(auditDir); } catch { return false; }
  const roundsOf = (suffix) => names.flatMap((n) => {
    const prefix = `${sid}-r`;
    if (!n.startsWith(prefix) || !n.endsWith(suffix)) return [];
    const round = n.slice(prefix.length, n.length - suffix.length);
    return /^[0-9]+$/.test(round) ? [Number(round)] : [];
  });
  const cardRound = Math.max(0, ...roundsOf('-structural-card.json'));
  if (cardRound > AUDIT_ROUND_CAPS.code.soft && Math.max(0, ...roundsOf('-result.json')) < cardRound) return true;
  // A blocked gate is current only if it SAW the last code round: the transcript it reviewed lists the rounds it read, so a
  // later round (a CONTINUE) is one the transcript does not hold. Round numbers, not clocks: nothing here depends on mtime.
  try {
    if (JSON.parse(fs.readFileSync(path.join(auditDir, `${sid}-gemini-result-v2.json`), 'utf8')).gateDisposition !== 'blocked') return false;
    let transcript = null;
    for (const f of [`${sid}-transcript-v2.json`, `${sid}-transcript.json`]) {
      try { transcript = JSON.parse(fs.readFileSync(path.join(auditDir, f), 'utf8')); break; } catch { /* try the next */ }
    }
    const seen = (transcript?.rounds ?? []).map((r) => r?.round).filter(Number.isInteger);
    return seen.length > 0 && Math.max(...seen) >= Math.max(0, ...roundsOf('-result.json'));
  } catch { return false; }
}

/** IO half: git facts + the SID's last round result. Any failure leaves the fact null (decide → unresolved). */
export function gatherPostCapFacts({ root, sid }) {
  const facts = { headSha: null, headTree: null, branch: null, sidRunId: null, sidAuditedSha: null, capped: false };
  try { facts.headSha = git(root, ['rev-parse', 'HEAD']); facts.headTree = git(root, ['rev-parse', 'HEAD^{tree}']); } catch { /* null */ }
  try { facts.branch = git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) || null; } catch { /* detached */ }
  if (typeof sid === 'string' && SID_RE.test(sid)) {
    facts.capped = sidStoppedAtCap(path.join(root, '.audit'), sid);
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

const ROUTE_EXIT = Object.freeze({ off: 2, 'foreign-evidence': 2, 'not-capped': 2, unresolved: 1, 'no-evidence': 1, nothing: 0 });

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
