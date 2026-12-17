#!/usr/bin/env node
/**
 * @fileoverview Read-only figures for the slim-instructions trial (docs/plans/slim-instructions-trial.md
 * §5.1), run by hand at checkpoints and deleted with the trial. Writes nothing; calls only `gh run list`
 * and `git show`. A figure with too few records is "not measured", never a pass.
 *
 *   node docs/research/slim-instructions-trial/figures.mjs baseline
 *   node docs/research/slim-instructions-trial/figures.mjs ci --since 2027-01-04 --until 2027-01-18
 *   node docs/research/slim-instructions-trial/figures.mjs sessions --since 2027-01-04
 *   node docs/research/slim-instructions-trial/figures.mjs reviews --since 2027-01-11
 *
 * `sessions` and `reviews` read this machine's Claude transcripts; --projects overrides the folder.
 */
import '../../../scripts/lib/help-guard-run.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../../../scripts/lib/child-process.mjs';
import { isInvokedAsScript } from '../../../scripts/lib/cli-entry.mjs';
import { SWITCH_FILE } from '../../../scripts/lib/final-review/input-profile.mjs';

const SLIM_FILE = 'claude-slim-instructions.md';
export const BASELINE = { since: '2026-12-03', until: '2026-12-17T01:10:00Z', failed: 42, commits: 402 };

// ── CI (A2) ──────────────────────────────────────────────────────────────────

/** One result per commit: its first completed run that passed or failed. Cancelled runs are counted apart. */
export function firstResults(runs) {
  const commits = new Map();
  let cancelled = 0;
  for (const r of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (r.conclusion === 'cancelled') { cancelled++; continue; }
    if (r.conclusion !== 'success' && r.conclusion !== 'failure') continue;
    if (!commits.has(r.headSha)) commits.set(r.headSha, { sha: r.headSha, createdAt: r.createdAt, failed: r.conclusion === 'failure' });
  }
  return { commits: [...commits.values()], cancelled };
}

/** The count the plan's baseline was taken with: distinct commits per status query, failures and successes added. */
export function baselineCount(failureRuns, successRuns, { since, until }) {
  const heads = (runs) => new Set(runs.filter((r) => r.createdAt >= since && r.createdAt < until).map((r) => r.headSha)).size;
  const failed = heads(failureRuns);
  return { failed, commits: failed + heads(successRuns) };
}

/** Stop rule A2 over the slim commits in order. */
export function judgeA2(slimCommits) {
  const at = (n, limit) => {
    if (slimCommits.length < n) return { state: 'not measured', have: slimCommits.length, need: n };
    const failed = slimCommits.slice(0, n).filter((c) => c.failed).length;
    return { state: failed >= limit ? 'stopped' : 'passed', failed, of: n };
  };
  return { first40: at(40, 10), first60: at(60, 13) };
}

/** Which side a commit was on, from the CLAUDE.md in its own tree; an unreadable commit is never guessed. */
export function sideOf(claudeMd) {
  if (typeof claudeMd !== 'string') return 'unknown';
  if (claudeMd.split('\n').some((l) => /^\s*@\S*claude-slim-instructions\.md\b/.test(l))) return 'slim';
  return /^\s*@\.?\/?AGENTS\.md\b/m.test(claudeMd) ? 'full' : 'unknown';
}

function claudeMdAt(sha) {
  try { return execFileSync('git', ['show', `${sha}:CLAUDE.md`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
}

/** A list that fills the page may have been cut short, and a cut list must not be counted. */
export function wholeList(runs, limit) {
  if (runs.length >= limit) throw new Error(`gh returned ${runs.length} runs, the page limit: narrow --since so the list is complete`);
  return runs;
}

function ghRuns(since, extra = []) {
  const limit = 1000;
  return wholeList(JSON.parse(execFileSync('gh', ['run', 'list', '--workflow', 'full-suite.yml', '--created', `>=${since.slice(0, 10)}`, '--limit', String(limit), '--json', 'headSha,conclusion,createdAt', ...extra], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })), limit);
}

// ── Sessions (A1, A4) ────────────────────────────────────────────────────────

const parseLines = (text) => text.split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });

/** What one transcript shows: which instructions loaded, the first request's size, whole reads of AGENTS.md. */
export function sessionFacts(entries) {
  const facts = { slim: null, firstRequest: null, readWholeAgents: false, edited: false, startedAt: null };
  for (const e of entries) {
    facts.startedAt ??= e.timestamp ?? null;
    if (e.attachment?.type === 'instructions' && facts.slim === null) {
      facts.slim = (e.attachment.files ?? []).some((f) => String(f.path).endsWith(SLIM_FILE));
    }
    if (e.isSidechain || e.type !== 'assistant') continue;
    const u = e.message?.usage;
    if (u && facts.firstRequest === null) facts.firstRequest = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (b.type !== 'tool_use') continue;
      if (b.name === 'Edit' || b.name === 'Write') facts.edited = true;
      if (b.name === 'Read' && /(^|[\\/])AGENTS\.md$/.test(b.input?.file_path ?? '') && !b.input.offset && !b.input.limit) facts.readWholeAgents = true;
    }
  }
  return facts;
}

const median = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Stop rule A4 over slim sessions, against the plan's measured first request of 116k. */
export function judgeA4(sessions, { baselineFirstRequest = 116_000, minSessions = 10 } = {}) {
  const slim = sessions.filter((s) => s.slim === true && s.firstRequest !== null);
  const unknown = sessions.filter((s) => s.slim === null).length;
  if (slim.length < minSessions) return { state: 'not measured', slimSessions: slim.length, need: minSessions, unknown };
  const firstRequest = median(slim.map((s) => s.firstRequest));
  const wholeReads = slim.filter((s) => s.readWholeAgents).length;
  const stopped = baselineFirstRequest - firstRequest < 15_000 || wholeReads * 3 > slim.length;
  return { state: stopped ? 'stopped' : 'passed', slimSessions: slim.length, firstRequest, wholeReads, unknown };
}

// ── Reviews (B2 to B4) ───────────────────────────────────────────────────────

const REVIEW_CALL = /gemini-review\.mjs["']?\s+review\b/;
const INPUT_LINE = /\[final-review\] input: (compact|today) —/;

/** Flags that rule compact input out on their own (§3.2), so a call without a record is not a failed compact one. */
export function flagsRuleOutCompact(command) {
  return /--mode[ =]plan\b|--round[ =]([2-9])\b|--batch\b|--role[ =]adjudicator-only\b|--provider[ =](?!gemini\b)\S+/.test(command);
}

/**
 * Exactly one group per call: 'compact', 'today' or 'failed-compact'.
 * @param {{command: string, result: object|null, output: string, switchPresent: boolean}} call
 */
export function classifyReview({ command, result, output, switchPresent }) {
  const recorded = result?._envelope?.inputProfile ?? INPUT_LINE.exec(output ?? '')?.[1] ?? null;
  const valid = Boolean(result?.verdict);
  if (recorded === 'today') return { group: 'today', valid };
  if (recorded === 'compact') return { group: 'compact', valid };
  return { group: switchPresent && !flagsRuleOutCompact(command) ? 'failed-compact' : 'today', valid };
}

/** B3 and B4 over the compact reviews in order; B2 needs a person to read the claims. */
export function judgeReviews(calls) {
  const compact = calls.filter((c) => c.group !== 'today');
  const count = { compact: calls.filter((c) => c.group === 'compact').length, today: calls.filter((c) => c.group === 'today').length, failedCompact: calls.filter((c) => c.group === 'failed-compact').length };
  let B3 = { state: 'not measured', have: compact.length, need: 10 };
  if (compact.length >= 10) {
    const badWindow = compact.some((_, i) => i + 10 <= compact.length && compact.slice(i, i + 10).filter((c) => !c.valid).length >= 2);
    B3 = { state: badWindow ? 'stopped' : 'passed' };
  }
  const costs = compact.slice(0, 20).map((c) => c.costUsd).filter((c) => typeof c === 'number');
  let B4 = { state: 'not measured', have: costs.length, need: 20 };
  if (costs.length >= 20) B4 = { state: median(costs) >= 0.34 ? 'stopped' : 'passed', medianCostUsd: median(costs) };
  const newFindings = compact.reduce((n, c) => n + (c.newFindings ?? 0), 0);
  return { count, B3, B4, newFindings, B2: { state: 'not measured', note: 'read each compact review\'s "missing" claims by hand' } };
}

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

/** Every `gemini-review.mjs review` call in one transcript, with what it left behind. */
export function reviewCalls(entries, { since = '' } = {}) {
  const pending = new Map();
  const calls = [];
  for (const e of entries) {
    for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (b.type === 'tool_use' && REVIEW_CALL.test(b.input?.command ?? '') && (e.timestamp ?? '') >= since) {
        const call = { command: b.input.command, cwd: e.cwd ?? '.', output: '' };
        pending.set(b.id, call);
        calls.push(call);
      } else if (b.type === 'tool_result' && pending.has(b.tool_use_id)) {
        pending.get(b.tool_use_id).output = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
      }
    }
  }
  return calls;
}

function settleCall(call) {
  const at = (re) => { const m = re.exec(call.command); return m ? path.resolve(call.cwd, m[1].replace(/^["']|["']$/g, '')) : null; };
  const out = at(/--out[ =]("[^"]+"|\S+)/);
  const errLog = at(/2>\s*("[^"]+"|[^\s;&|]+)/);
  // A path still holding a shell variable resolves to no file: the record is missing, never invented.
  const result = out ? readJson(out) : null;
  const output = `${call.output}\n${errLog ? readText(errLog) : ''}`;
  const switchPresent = fs.existsSync(path.join(call.cwd, SWITCH_FILE));
  return { ...classifyReview({ command: call.command, result, output, switchPresent }), costUsd: result?._usage?.costUsd, newFindings: result?.new_findings?.length };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function transcripts(projects) {
  return fs.readdirSync(projects).filter((d) => d.includes('claude-engineering-skills')).flatMap((d) =>
    fs.readdirSync(path.join(projects, d)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(projects, d, f)));
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name, fallback) => { const i = rest.indexOf(name); return i === -1 ? fallback : rest[i + 1]; };
  const since = flag('--since', BASELINE.since);
  const until = flag('--until', '9999');
  const projects = flag('--projects', path.join(os.homedir(), '.claude', 'projects'));
  let report;
  if (command === 'baseline') {
    const measured = baselineCount(ghRuns(BASELINE.since, ['--status', 'failure']), ghRuns(BASELINE.since, ['--status', 'success']), BASELINE);
    const counted = firstResults(ghRuns(BASELINE.since).filter((r) => r.createdAt >= BASELINE.since && r.createdAt < BASELINE.until));
    report = {
      recorded: { failed: BASELINE.failed, commits: BASELINE.commits }, reproduced: measured,
      matches: measured.failed === BASELINE.failed && measured.commits === BASELINE.commits,
      sameWindowByTrialCountingRules: { failed: counted.commits.filter((c) => c.failed).length, commits: counted.commits.length, cancelledRuns: counted.cancelled },
    };
    if (!report.matches) process.exitCode = 1;
  } else if (command === 'ci') {
    const { commits, cancelled } = firstResults(ghRuns(since).filter((r) => r.createdAt >= since && r.createdAt < until));
    const sided = commits.map((c) => ({ ...c, side: sideOf(claudeMdAt(c.sha)) }));
    const tally = Object.fromEntries(['slim', 'full', 'unknown'].map((s) => [s, { commits: sided.filter((c) => c.side === s).length, failed: sided.filter((c) => c.side === s && c.failed).length }]));
    report = { since, until, cancelledRuns: cancelled, sides: tally, A2: judgeA2(sided.filter((c) => c.side === 'slim')) };
  } else if (command === 'sessions') {
    const all = transcripts(projects).map((f) => sessionFacts(parseLines(readText(f)))).filter((s) => (s.startedAt ?? '') >= since && (s.startedAt ?? '') < until);
    report = { since, until, sessions: all.length, editedFiles: all.filter((s) => s.edited).length, A4: judgeA4(all) };
  } else if (command === 'reviews') {
    const calls = transcripts(projects).flatMap((f) => reviewCalls(parseLines(readText(f)), { since }));
    report = { since, ...judgeReviews(calls.map(settleCall)) };
  } else {
    process.stderr.write('Usage: figures.mjs baseline | ci | sessions | reviews [--since <date>] [--until <date>] [--projects <dir>]\n');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (isInvokedAsScript(import.meta.url)) main();
