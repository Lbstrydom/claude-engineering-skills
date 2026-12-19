#!/usr/bin/env node
/**
 * @fileoverview Replay of Gemini plan reviews, today's input against the compact input. Design and the rule
 * for "worse": plan-replay-design.md (frozen before any run). Resumable: every result is written as it lands
 * and a finished run is never bought twice. Deleted with the trial.
 *
 *   node docs/research/slim-instructions-trial/plan-replay.mjs estimate
 *   node docs/research/slim-instructions-trial/plan-replay.mjs run [--limit 5]   (spends money, stops at the cap)
 *   node docs/research/slim-instructions-trial/plan-replay.mjs report
 *
 * Flags: --records <dir> (the saved transcripts), --out <dir> (results, default .audit/plan-replay), --cap <usd>.
 * Nothing is written to the audit store; none of the CLI's after-review filters run.
 */
import '../../../scripts/lib/help-guard-run.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { execFileSync } from '../../../scripts/lib/child-process.mjs';
import { isInvokedAsScript } from '../../../scripts/lib/cli-entry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MANIFEST = path.join(HERE, 'plan-replay-manifest.json');
export const DEFAULT_CAP_USD = 10;
/** The dearest single call seen in 21 days is $0.354. */
export const RESERVE_USD = 0.36;
const EXPECTED_USD = { today: 0.27, compact: 0.15 };

// ── The matrix and the budget ────────────────────────────────────────────────

/** Paired runs first, so a stop leaves paired data; then the repeats on the variance plans. */
export function buildMatrix(manifest) {
  const cells = [];
  for (const p of manifest.plans) for (const arm of ['today', 'compact']) cells.push({ plan: p.id, arm, rep: 1 });
  for (const arm of ['today', 'compact']) for (const rep of [2, 3]) for (const id of manifest.variance_plans) cells.push({ plan: id, arm, rep });
  return cells;
}
export const cellName = (c) => `${c.plan}__${c.arm}__${c.rep}`;

export function estimate(cells, { cap = DEFAULT_CAP_USD, reserve = RESERVE_USD } = {}) {
  const expected = cells.reduce((n, c) => n + EXPECTED_USD[c.arm], 0);
  const worst = cells.length * reserve;
  return { runs: cells.length, expectedUsd: +expected.toFixed(2), worstCaseUsd: +worst.toFixed(2), cap, overCap: worst > cap };
}

/** May one more run start? Spend so far plus the dearest call seen must stay within the cap. */
export const mayRun = (spentUsd, { cap = DEFAULT_CAP_USD, reserve = RESERVE_USD } = {}) => spentUsd + reserve <= cap;

// ── False "missing" claims ───────────────────────────────────────────────────

const MISSING = /(does not exist|doesn't exist|do not exist|no such (file|path)|is missing|are missing|missing from|not present|non-?existent|absent|cannot be found|could not be found|not found)/i;
const PATH = /`([A-Za-z0-9_.@/-]+\.[A-Za-z0-9]+|[A-Za-z0-9_.@-]+\/[A-Za-z0-9_./@-]*)`/g;

/** Paths named in a sentence that says something is missing. Candidates only: a person reads each one. */
export function missingClaimPaths(finding) {
  const text = [finding.category, finding.detail, finding.risk, finding.recommendation].filter(Boolean).join('. ');
  const found = new Set();
  for (const sentence of text.split(/(?<=[.;])\s+/)) {
    if (!MISSING.test(sentence)) continue;
    for (const m of sentence.matchAll(PATH)) found.add(m[1]);
  }
  return [...found];
}

/** The candidates that do exist in the repository at `commit`: the claim was false. */
export function falseMissingClaims(findings, existsAt) {
  return findings.flatMap((f) => missingClaimPaths(f).filter((p) => existsAt(p)).map((p) => ({ id: f.id, path: p })));
}

// ── The rule for "worse" (plan-replay-design.md §5) ──────────────────────────

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const cls = (verdict) => (verdict === 'APPROVE' ? 'approve' : 'other');

/**
 * @param {Array<{plan:string,arm:string,rep:number,verdict:string,newFindings:number,falseMissing:number,costUsd:number}>} rows
 * @param {string[]} variancePlans
 */
export function judge(rows, variancePlans) {
  const get = (plan, arm, rep) => rows.find((r) => r.plan === plan && r.arm === arm && r.rep === rep);
  const plans = [...new Set(rows.map((r) => r.plan))].filter((p) => get(p, 'today', 1) && get(p, 'compact', 1));
  const n = plans.length;
  const varPairs = variancePlans.flatMap((p) => [2, 3].map((rep) => [get(p, 'today', 1), get(p, 'today', rep)])).filter(([a, b]) => a && b);
  const sum = (arm, f) => plans.reduce((t, p) => t + f(get(p, arm, 1)), 0);

  const differs = plans.filter((p) => cls(get(p, 'today', 1).verdict) !== cls(get(p, 'compact', 1).verdict)).length;
  const varDiffers = varPairs.filter(([a, b]) => cls(a.verdict) !== cls(b.verdict)).length;
  const verdict = { differs, of: n, todayAgainstToday: `${varDiffers} of ${varPairs.length}`, worse: n >= 9 && differs >= 3 && varPairs.length > 0 && differs / n > varDiffers / varPairs.length };

  const nfToday = sum('today', (r) => r.newFindings);
  const nfCompact = sum('compact', (r) => r.newFindings);
  const noise = varPairs.length ? (varPairs.reduce((t, [a, b]) => t + Math.abs(a.newFindings - b.newFindings), 0) / varPairs.length) * 3 : null;
  const newFindings = { today: nfToday, compact: nfCompact, noise, worse: noise !== null && nfCompact < 0.7 * nfToday && nfToday - nfCompact > noise };

  const fmToday = sum('today', (r) => r.falseMissing);
  const fmCompact = sum('compact', (r) => r.falseMissing);
  const falseMissing = { today: fmToday, compact: fmCompact, worse: fmCompact - fmToday >= 2 };

  const mT = median(plans.map((p) => get(p, 'today', 1).costUsd));
  const mC = median(plans.map((p) => get(p, 'compact', 1).costUsd));
  const saving = mT ? 1 - mC / mT : null;
  const cost = { medianToday: mT, medianCompact: mC, saving, notWorthIt: saving !== null && saving < 0.1 };

  const complete = n >= 9 && varPairs.length === 4;
  const worse = verdict.worse || newFindings.worse || falseMissing.worse;
  return { pairedPlans: n, complete, verdict, newFindings, falseMissing, cost, outcome: !complete ? 'incomplete' : worse ? 'WORSE' : cost.notWorthIt ? 'not worse, not worth it' : 'not worse' };
}

// ── Running ──────────────────────────────────────────────────────────────────

const git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readManifest = () => JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const resultPath = (out, c) => path.join(out, `${cellName(c)}.json`);
const readResult = (out, c) => { try { return JSON.parse(fs.readFileSync(resultPath(out, c), 'utf8')); } catch { return null; } };
const writeAtomic = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, text); fs.renameSync(`${file}.tmp`, file); };

/** A finished run with no price counts as the dearest call seen, never as free. */
export const spentSoFar = (out, cells) => cells.reduce((t, c) => { const r = readResult(out, c); return t + (r?.usage ? (r.usage.costUsd ?? RESERVE_USD) : 0); }, 0);

function existsAtCommit(commit) {
  return (p) => { try { git(['cat-file', '-e', `${commit}:${p}`]); return true; } catch { return false; } };
}

function inputsFor(manifest, plan, records) {
  const entry = manifest.plans.find((p) => p.id === plan);
  const transcript = fs.readFileSync(path.join(records, entry.transcript_file));
  if (sha256(transcript) !== entry.transcript_sha256) throw new Error(`transcript ${entry.transcript_file} does not match the manifest hash`);
  return { entry, transcript: transcript.toString('utf8'), planText: git(['show', `${entry.plan_commit}:${entry.plan_file}`]) };
}

async function runCells({ out, records, cap, limit }) {
  const manifest = readManifest();
  const cells = buildMatrix(manifest);
  await import('../../../scripts/lib/load-env.mjs');
  const { runReviewWithRetry } = await import('../../../scripts/gemini-review.mjs');
  const { finalReviewCostUsd } = await import('../../../scripts/lib/telemetry/final-review-call.mjs');
  const providers = await import('../../../scripts/lib/final-review/providers.mjs');
  const context = await import('../../../scripts/lib/context.mjs');
  await providers.refreshProviderModels();
  const model = providers.PROVIDERS.gemini.resolveModel();
  if (model !== manifest.model) throw new Error(`the review resolves to ${model}, the design says ${manifest.model}: stop`);
  const client = await providers.buildClient('gemini');
  const { SWITCH_FILE } = await import('../../../scripts/lib/final-review/input-profile.mjs');
  const projectFacts = JSON.parse(fs.readFileSync(SWITCH_FILE, 'utf8')).projectFacts;
  const head = git(['rev-parse', 'HEAD']).trim();

  const briefFile = path.join(out, 'brief.txt');
  if (!fs.existsSync(briefFile)) { await context.initAuditBrief(); writeAtomic(briefFile, context.readProjectContext()); }
  const brief = fs.readFileSync(briefFile, 'utf8');

  let started = 0;
  for (const cell of cells) {
    const done = readResult(out, cell);
    if (done?.usage) continue;                         // never buy a finished run twice
    if ((done?.attempts ?? 0) >= 2) { process.stderr.write(`  skip ${cellName(cell)}: failed twice\n`); continue; }
    if (limit && started >= limit) break;
    const spent = spentSoFar(out, cells);
    if (!mayRun(spent, { cap })) { process.stderr.write(`  STOP: spent $${spent.toFixed(2)} of $${cap}; the next run could pass the cap\n`); break; }
    const { entry, transcript, planText } = inputsFor(manifest, cell.plan, records);
    const options = cell.arm === 'compact' ? { inputProfile: { profile: 'compact', projectFacts, reason: 'plan replay' } } : {};
    process.stderr.write(`  run ${cellName(cell)} (spent so far $${spent.toFixed(2)})\n`);
    started++;
    try {
      const r = await runReviewWithRetry('gemini', client, planText, transcript, brief, 'plan', null, options);
      const findings = r.result.new_findings ?? [];
      writeAtomic(resultPath(out, cell), JSON.stringify({
        cell, head, planCommit: entry.plan_commit, usage: { ...r.usage, costUsd: finalReviewCostUsd(r.usage, model) }, latencyMs: r.latencyMs, inputProfile: r.result._envelope?.inputProfile ?? null,
        verdict: r.result.verdict, newFindings: findings.length, falseMissing: falseMissingClaims(findings, existsAtCommit(entry.plan_commit)),
        result: r.result,
      }, null, 1));
    } catch (err) {
      writeAtomic(resultPath(out, cell), JSON.stringify({ cell, attempts: (done?.attempts ?? 0) + 1, error: String(err.message).slice(0, 500) }));
      process.stderr.write(`  FAILED ${cellName(cell)}: ${String(err.message).slice(0, 200)}\n`);
    }
  }
}

function report(out) {
  const manifest = readManifest();
  const cells = buildMatrix(manifest);
  const rows = cells.flatMap((c) => {
    const r = readResult(out, c);
    return r?.usage ? [{ plan: c.plan, arm: c.arm, rep: c.rep, verdict: r.verdict, newFindings: r.newFindings, falseMissing: r.falseMissing.length, costUsd: r.usage.costUsd ?? RESERVE_USD, head: r.head }] : [];
  });
  const heads = new Set(rows.map((r) => r.head));
  return { done: `${rows.length} of ${cells.length}`, spentUsd: +spentSoFar(out, cells).toFixed(3), headsUsed: [...heads], rows, judged: judge(rows, manifest.variance_plans) };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name, fallback) => { const i = rest.indexOf(name); return i === -1 ? fallback : rest[i + 1]; };
  const out = path.resolve(flag('--out', '.audit/plan-replay'));
  const cap = Number(flag('--cap', DEFAULT_CAP_USD));
  const records = flag('--records', 'C:/tmp/ces-audit-records-20261219');
  if (command === 'estimate') {
    const e = estimate(buildMatrix(readManifest()), { cap });
    process.stdout.write(`${JSON.stringify(e, null, 2)}\n`);
    if (e.overCap) process.exitCode = 1;
  } else if (command === 'report') {
    process.stdout.write(`${JSON.stringify(report(out), null, 2)}\n`);
  } else if (command === 'run') {
    return runCells({ out, records: path.resolve(records), cap, limit: Number(flag('--limit', 0)) }).then(() => { process.stdout.write(`${JSON.stringify({ spentUsd: +spentSoFar(out, buildMatrix(readManifest())).toFixed(3) })}\n`); });
  } else {
    process.stderr.write('Usage: plan-replay.mjs estimate | run [--limit n] | report  [--records <dir>] [--out <dir>] [--cap <usd>]\n');
    process.exitCode = 2;
  }
}

if (isInvokedAsScript(import.meta.url)) await main();
