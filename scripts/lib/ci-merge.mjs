/**
 * @fileoverview Wait for CI on the EXACT head of a PR, report a verdict per check, and (only when the caller asked)
 * merge safely. The decision logic behind `scripts/ci-merge.mjs`; every effect (gh, clock, sleep) is injected, so a
 * fake `gh` drives each branch in tests.
 *
 * Rules, each from a consumer incident (docs/research/consumer-feedback-2026-11-11.md theme 2):
 *  - EVERY check on the head is waited for, never one named check (WCA #1261 ended early tracking one).
 *  - A failing check passes only when its NAME is on the allowed list. `UNSTABLE` is refused unless every failing
 *    check is allowed, and an UNSTABLE with no failing check to explain it is refused too (WCA #1278 merged gitleaks red).
 *  - A rollup with no checks is "nothing measured", never green: it is polled for a grace period, then refused.
 *  - BEHIND -> `gh pr update-branch`, then re-wait on the NEW head. Merge uses `--squash --match-head-commit <sha>` with
 *    the head the checks passed on, so a push after the wait is rejected by GitHub itself.
 *  - Merging happens only when `merge` is set by the caller. Waiting alone never mutates anything.
 *  - A head that moves while waiting, when we did not move it, refuses a merge (the caller approved a different commit);
 *    in report mode it is followed and recorded.
 *  - A timeout names what is still pending.
 *  - TRAIN mode (`train: true`, docs/plans/consumer-merge-train.md) adds three rules for a serial batch of audited PRs:
 *    a head that EVER had a failing check run is red (a green rerun may diagnose, never clear), checked on the audited
 *    head and on the head about to merge; behind-ness is asked of GitHub's compare API, so a base that does not require
 *    up-to-date branches still gets the update + re-wait; and nothing local (no git, no local base) is ever read.
 *
 * @module scripts/lib/ci-merge
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { squashBodyOverride } from './ai-coauthor.mjs';

export const MERGE_RE_READ_TRIES = 3;
const PASS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const STATUS_PENDING = new Set(['PENDING', 'EXPECTED']);
/** Check-run conclusions that make a head red for good (ci-verdict's set). `cancelled` is not one: supersession cancels routinely. */
export const RED_CONCLUSIONS = Object.freeze(new Set(['failure', 'timed_out', 'startup_failure']));

/**
 * One rollup entry -> `{name, state: 'pass'|'fail'|'pending', conclusion}`. A malformed entry is pending, never a pass.
 * @param {any} c
 */
export function classifyCheck(c) {
  if (!c || typeof c !== 'object') return { name: '(unreadable check)', state: 'pending', conclusion: null };
  const name = String(c.name ?? c.context ?? '(unnamed check)');
  if (c.__typename === 'StatusContext' || (c.context && !c.name)) {
    const s = String(c.state ?? '').toUpperCase();
    if (s === 'SUCCESS') return { name, state: 'pass', conclusion: s };
    if (STATUS_PENDING.has(s) || !s) return { name, state: 'pending', conclusion: s || null };
    return { name, state: 'fail', conclusion: s };
  }
  const status = String(c.status ?? '').toUpperCase();
  const conclusion = String(c.conclusion ?? '').toUpperCase();
  if (status !== 'COMPLETED') return { name, state: 'pending', conclusion: conclusion || status || null };
  return { name, state: PASS.has(conclusion) ? 'pass' : 'fail', conclusion };
}

/** @param {unknown} rollup */
export function classifyRollup(rollup) {
  return (Array.isArray(rollup) ? rollup : []).map(classifyCheck);
}

/** `--allow-fail a,b` (repeatable) -> a Set of exact check names. */
export function parseNameList(values) {
  return new Set([].concat(values ?? []).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean));
}

/** `owner/name` out of a PR url, or null. */
export function repoFromUrl(url) {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(String(url ?? ''));
  return m ? m[1] : null;
}

const VIEW_FIELDS = 'number,url,state,isDraft,headRefOid,mergeStateStatus,statusCheckRollup,mergeCommit,baseRefName';

/**
 * @typedef {object} Deps
 * @property {(args: string[]) => {status: number|null, stdout: string, stderr: string, error?: any}} gh
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} now
 * @property {(msg: string) => void} [log]
 *
 * @typedef {object} Opts
 * @property {boolean} [merge]            the caller's explicit merge decision; absent = report only
 * @property {Set<string>} [allowFail]    check names whose failure is tolerated
 * @property {Set<string>} [expect]       check names that must be present in the rollup before a verdict
 * @property {boolean} [failFast]         stop at the first disallowed failure instead of waiting for the rest
 * @property {boolean} [followHead]       merge mode: follow a head someone else moved instead of refusing
 * @property {string|null} [expectHead]   the sha the caller pushed; a different head on the first read is refused (the checks would be for another commit)
 * @property {number} [settleMs]          how long the set of check names must stay unchanged once all are terminal (a slower workflow may not have registered yet)
 * @property {string|null} [deployWait]   check-run name on the merge commit to wait for after merging
 * @property {number} [timeoutMs] @property {number} [pollMs] @property {number} [blockedGraceMs]
 * @property {number} [noChecksGraceMs] @property {number} [updateSettleMs] @property {number} [maxUpdates]
 * @property {number} [deployTimeoutMs]
 * @property {boolean} [train]            train mode: ever-red check before merging, behind via compare (see the module rules)
 */

export const DEFAULTS = Object.freeze({
  timeoutMs: 45 * 60_000, pollMs: 20_000, blockedGraceMs: 90_000, noChecksGraceMs: 120_000,
  updateSettleMs: 90_000, settleMs: 60_000, maxUpdates: 3, deployTimeoutMs: 20 * 60_000,
});

/**
 * The squash body to pass when GitHub's default one would carry an AI co-author line: `{body: null}` keeps the
 * default. Only where the repo has the commit-msg hook (`d.stripAiCoAuthors`). `{error}` when it could not be
 * checked: merging then could put the line on the base branch, so the caller refuses.
 */
function cleanSquashBody(ref, repo, ghRepo, d) {
  if (!d.stripAiCoAuthors?.()) return { body: null };
  try {
    const read = (args) => {
      const r = d.gh(args);
      if (r.error || r.status !== 0) throw new Error(String(r.stderr ?? r.error?.message ?? `gh exited ${r.status}`).trim().split('\n')[0]);
      return r.stdout;
    };
    const view = JSON.parse(read(['pr', 'view', ...prArgs(ref, repo), '--json', 'commits,body,author']));
    const setting = read(['api', `repos/${ghRepo}`, '--jq', '.squash_merge_commit_message']).trim();
    return { body: squashBodyOverride(view, setting) };
  } catch (e) {
    return { error: e.message };
  }
}

/** Run `fn` with `--body-file` args holding `body` (none when null). A failed cleanup never replaces `fn`'s result. */
function withBodyFile(body, fn) {
  if (body === null) return fn([]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-merge-body-'));
  try {
    fs.writeFileSync(path.join(dir, 'body.txt'), body);
    return fn(['--body-file', path.join(dir, 'body.txt')]);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* a stray temp file is not a merge outcome */ }
  }
}

const prArgs = (ref, repo) => [...(ref === 'current' ? [] : [String(ref)]), ...(repo ? ['--repo', repo] : [])];

function readView(ref, repo, d) {
  let last = '';
  for (let i = 0; i < MERGE_RE_READ_TRIES; i += 1) {
    const r = d.gh(['pr', 'view', ...prArgs(ref, repo), '--json', VIEW_FIELDS]);
    if (r.error || r.status !== 0) { last = (r.error?.message ?? r.stderr ?? '').toString().trim().split('\n')[0] || `gh exited ${r.status}`; continue; }
    try { return { ok: true, view: JSON.parse(r.stdout) }; } catch { last = 'gh printed unparseable JSON'; }
  }
  return { ok: false, error: last };
}

const firstLine = (r) => String(r.stderr ?? r.error?.message ?? '').trim().split(/\r?\n/)[0] || `gh exited ${r.status}`;

/** Commit-status states that make a head red for good. */
export const RED_STATUS_STATES = Object.freeze(new Set(['failure', 'error']));

/**
 * Which check names ever went red on a head, across EVERY record: each check-run attempt (`check-runs?filter=all`) and each
 * commit status ever posted (`statuses`, which GitHub keeps in full). A name/context on `allow` is ignored.
 * @param {Array<{name?: string, status?: string, conclusion?: string|null}>} runs
 * @param {Array<{context?: string, state?: string}>} [statuses]
 * @param {Set<string>} [allow]
 * @returns {string[]} the red names, sorted and unique
 */
export function classifyAttempts(runs, statuses = [], allow = new Set()) {
  const red = new Set();
  for (const r of Array.isArray(runs) ? runs : []) {
    if (String(r?.status ?? '').toLowerCase() !== 'completed') continue;
    const name = String(r?.name ?? '(unnamed check)');
    if (RED_CONCLUSIONS.has(String(r?.conclusion ?? '').toLowerCase()) && !allow.has(name)) red.add(name);
  }
  for (const st of Array.isArray(statuses) ? statuses : []) {
    const name = String(st?.context ?? '(unnamed status)');
    if (RED_STATUS_STATES.has(String(st?.state ?? '').toLowerCase()) && !allow.has(name)) red.add(name);
  }
  return [...red].sort();
}

const CHECK_RUN_STATUSES = new Set(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']);
const CHECK_RUN_CONCLUSIONS = new Set(['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure']);
const STATUS_STATES = new Set(['error', 'failure', 'pending', 'success']);
const nonEmpty = (s) => typeof s === 'string' && s.length > 0;

/** A history record is VALID, not merely present: a projected null or an unknown value is unmeasured, never ignored as clean. */
export const HISTORY_SHAPES = Object.freeze({
  page: (r) => r.page === true && Number.isSafeInteger(r.total) && r.total >= 0 && Number.isSafeInteger(r.n) && r.n >= 0,
  checkRun: (r) => nonEmpty(r.name) && CHECK_RUN_STATUSES.has(r.status)
    && (r.status === 'completed' ? CHECK_RUN_CONCLUSIONS.has(r.conclusion) : (r.conclusion === null || CHECK_RUN_CONCLUSIONS.has(r.conclusion))),
  status: (r) => nonEmpty(r.context) && STATUS_STATES.has(r.state),
});

/**
 * Run one paginated `gh api` read of JSON lines. Every line must be an object some predicate in `shapes` accepts, else the read is
 * unmeasured. Returns the rows grouped by the index of the predicate that accepted them.
 */
function readJsonLines(d, args, shapes, what) {
  const r = d.gh(['api', '--paginate', ...args]);
  if (r.error || r.status !== 0) return { ok: false, error: `${what}: ${firstLine(r)}` };
  const groups = shapes.map(() => []);
  for (const line of String(r.stdout).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { return { ok: false, error: `${what}: an unparseable line` }; }
    const i = row && typeof row === 'object' && !Array.isArray(row) ? shapes.findIndex((ok) => ok(row)) : -1;
    if (i < 0) return { ok: false, error: `${what}: an invalid record (${line.trim().slice(0, 120)})` };
    groups[i].push(row);
  }
  return { ok: true, groups };
}

/**
 * Is a paginated check-run read complete? Every page reports GitHub's `total_count` and its own row count in a metadata line
 * (emitted even for an empty page): at least one page, one agreed total, and page counts, rows received and total all equal.
 * @returns {string|null} why it is incomplete, or null
 */
export function checkRunsIncomplete(pages, rows) {
  if (!pages.length) return 'no page metadata (nothing says how many check runs exist)';
  const totals = new Set(pages.map((p) => p.total));
  if (totals.size !== 1 || !Number.isSafeInteger(pages[0].total)) return `pages disagree on the total (${[...totals].join('/')})`;
  const counted = pages.reduce((n, p) => n + (Number.isSafeInteger(p.n) ? p.n : NaN), 0);
  if (counted !== rows.length || rows.length !== pages[0].total) return `received ${rows.length} of the ${pages[0].total} GitHub reports`;
  return null;
}

/**
 * Every check-run attempt (latest and superseded) and every commit status ever posted on `sha`. Unreadable or malformed is
 * `{ok:false}`, never an empty (clean) history.
 * @returns {{ok: true, runs: object[], statuses: object[]} | {ok: false, error: string}}
 */
export function readAllAttempts(repo, sha, d) {
  if (!repo) return { ok: false, error: 'no repository to read check history from' };
  // `--jq` runs per page: a check-run page is an object wrapping `check_runs` with GitHub's own `total_count`. Each page prints
  // one metadata line (even when empty), then its rows.
  const runs = readJsonLines(d, [`repos/${repo}/commits/${sha}/check-runs?filter=all&per_page=100`, '--jq',
    // A page that is not an object with an ARRAY `check_runs` is a jq error: `length` and `[]` would also accept an object.
    'if type == "object" and (.check_runs | type) == "array" then ({page: true, total: .total_count, n: (.check_runs | length)}, (.check_runs[] | {name,status,conclusion})) else error("a check-run page of an unexpected shape") end'],
  [HISTORY_SHAPES.page, HISTORY_SHAPES.checkRun], 'check runs');
  if (!runs.ok) return runs;
  const [pages, rows] = runs.groups;
  const gap = checkRunsIncomplete(pages, rows);
  if (gap) return { ok: false, error: `check runs on ${sha.slice(0, 8)}: ${gap}` };
  // Each status page must be an array: `.[]` flattens it, and an empty array prints nothing (an empty history, not an error).
  // A page of any other type is a jq error (non-zero exit), never iterated: `.[]` over an object would silently yield its values.
  const statuses = readJsonLines(d, [`repos/${repo}/commits/${sha}/statuses?per_page=100`, '--jq',
    'if type == "array" then (.[] | {context,state}) else error("a status page that is not an array") end'], [HISTORY_SHAPES.status], 'commit statuses');
  if (!statuses.ok) return statuses;
  return { ok: true, runs: rows, statuses: statuses.groups[0] };
}

const SHA40 = /^[0-9a-f]{40}$/;

/**
 * How many commits `head` is behind `base`, and the base commit compared (the TESTED base), asked of GitHub's compare API so the
 * answer does not depend on whether the base requires up-to-date branches. Unreadable is `{ok:false}`, never 0.
 * @returns {{ok: true, behindBy: number, baseSha: string} | {ok: false, error: string}}
 */
export function readBehindBy(repo, base, head, d) {
  if (!repo || !base) return { ok: false, error: 'no repository or base branch to compare against' };
  const r = d.gh(['api', `repos/${repo}/compare/${encodeURIComponent(base)}...${head}`, '--jq', '{behind: .behind_by, base: .base_commit.sha}']);
  if (r.error || r.status !== 0) return { ok: false, error: firstLine(r) };
  let j;
  try { j = JSON.parse(String(r.stdout)); } catch { return { ok: false, error: `compare returned "${String(r.stdout).trim().slice(0, 60)}"` }; }
  const n = j?.behind;
  if (!Number.isSafeInteger(n) || n < 0 || !SHA40.test(String(j?.base ?? ''))) return { ok: false, error: `compare returned behind ${JSON.stringify(n)}, base ${JSON.stringify(j?.base ?? null)}` };
  return { ok: true, behindBy: n, baseSha: j.base };
}

/** The parent shas of a commit on GitHub, or null when unreadable. */
function commitParents(d, repo, sha) {
  const r = d.gh(['api', `repos/${repo}/commits/${sha}`, '--jq', '[.parents[].sha]']);
  if (r.error || r.status !== 0) return null;
  try { const ps = JSON.parse(r.stdout); return Array.isArray(ps) && ps.every((p) => typeof p === 'string') ? ps : null; } catch { return null; }
}

/** Is commit `sha` contained in branch `base` (compare sha...base is identical or ahead)? Unreadable counts as NO. */
function containedInBase(d, repo, sha, base) {
  const r = d.gh(['api', `repos/${repo}/compare/${sha}...${encodeURIComponent(base)}`, '--jq', '.status']);
  if (r.error || r.status !== 0) return false;
  const st = String(r.stdout).trim().replace(/^"|"$/g, '');
  return st === 'identical' || st === 'ahead';
}

/**
 * Wait for, report on, and optionally merge ONE pull request.
 * @param {string|number} ref  PR number, or `current` for the current branch's PR
 * @param {{repo?: string|null} & Opts} options
 * @param {Deps} d
 */
export async function processPr(ref, options, d) {
  const o = { ...DEFAULTS, ...options };
  const repo = options.repo ?? null;
  const allow = o.allowFail ?? new Set();
  const expect = o.expect ?? new Set();
  const log = d.log ?? (() => {});
  const started = d.now();
  const out = { pr: ref, head: null, verdict: 'pending', reason: null, ok: false, merged: false, checks: [], pending: [], failures: [], allowedFailures: [], headChanges: [], updates: 0, mergeState: null };
  const finish = (verdict, reason, extra = {}) => Object.assign(out, { verdict, reason, ok: verdict === 'green' || verdict === 'merged', ...extra });

  let expectedHead = null;
  let ownMove = false;
  let awaitingNewHeadFrom = null;
  let awaitSince = 0;
  let blockedSince = null;
  let noChecksSince = null;
  let settleSig = null;
  let pinned = o.expectHead ?? null; // moves only to a head our own verified update-branch produced
  let settleSince = 0;
  let auditedHead = null; // train: the first head read, which the pin already proved is the audited one
  let lockedBase = null; // train: the base branch at the first read
  let auditedHistoryClean = false; // train: the audited head's full history was read and is clean (before any update-branch)

  for (;;) {
    const elapsed = d.now() - started;
    const rv = readView(ref, repo, d);
    if (!rv.ok) return finish('refused', 'gh-error', { detail: rv.error });
    const v = rv.view;
    if (v.number != null) out.number = v.number;
    out.url = v.url ?? out.url;
    if (v.state && v.state !== 'OPEN') return finish('refused', `not-open:${v.state}`, { head: v.headRefOid ?? out.head });
    if (v.isDraft) return finish('refused', 'draft', { head: v.headRefOid });

    const head = v.headRefOid;
    out.head = head;
    if (o.train) {
      // The destination is locked at the first read: --match-head-commit binds the head, nothing binds the base (a retarget).
      lockedBase ??= v.baseRefName ?? null;
      if (!lockedBase) return finish('refused', 'base-unmeasured', { head, detail: 'GitHub did not name the base branch; nothing says where this would land' });
      if (v.baseRefName !== lockedBase) return finish('refused', 'base-changed', { head, detail: `the PR now targets ${v.baseRefName}, not ${lockedBase} as when the train first read it` });
      out.base = lockedBase;
    }
    if (pinned &&!String(head).startsWith(pinned) && !(ownMove && awaitingNewHeadFrom === expectedHead)) {
      return finish('refused', 'head-mismatch', { head, detail: `the PR head is ${head}, not the pushed ${pinned}; its checks are for another commit` });
    }
    auditedHead ??= head;
    if (expectedHead && head !== expectedHead) {
      out.headChanges.push({ from: expectedHead, to: head });
      settleSig = null;
      if (ownMove && awaitingNewHeadFrom === expectedHead && isOwnUpdate(d, v.url ?? out.url, expectedHead, head, o.train ? { base: v.baseRefName } : null)) { ownMove = false; awaitingNewHeadFrom = null; if (pinned) pinned = head; }
      else if (o.merge && !o.followHead) {
        return finish('refused', 'head-moved', { detail: `head moved ${expectedHead} -> ${head} while waiting; the merge decision covered ${expectedHead}` });
      }
      blockedSince = null; noChecksSince = null;
    }
    expectedHead = head;

    const checks = classifyRollup(v.statusCheckRollup);
    const names = new Set(checks.map((c) => c.name));
    const missing = [...expect].filter((n) => !names.has(n));
    const failures = checks.filter((c) => c.state === 'fail');
    const bad = failures.filter((c) => !allow.has(c.name));
    const pendingChecks = checks.filter((c) => c.state === 'pending');
    Object.assign(out, {
      checks: checks.map((c) => ({ ...c, allowed: c.state === 'fail' && allow.has(c.name) })),
      pending: pendingChecks.map((c) => c.name),
      failures: bad.map((c) => c.name), allowedFailures: failures.filter((c) => allow.has(c.name)).map((c) => c.name),
      mergeState: v.mergeStateStatus ?? null,
    });

    if (bad.length && (o.failFast || pendingChecks.length === 0)) {
      return finish('failed', 'check-failed', { head });
    }

    const timedOut = () => finish('timeout', 'timeout', {
      head, detail: `no verdict after ${Math.round(elapsed / 1000)}s`,
      pending: [...pendingChecks.map((c) => c.name), ...missing.map((n) => `${n} (expected, not reported)`), ...(checks.length === 0 ? ['(no checks reported yet)'] : [])],
    });

    // Not everything is in yet: no checks at all, an expected check not yet reported, or a check still running.
    if (checks.length === 0) {
      noChecksSince ??= d.now();
      if (d.now() - noChecksSince >= o.noChecksGraceMs) return finish('refused', 'no-checks-reported', { head, detail: 'nothing was measured; a PR with no checks is not green' });
    }
    if (pendingChecks.length) settleSig = null; // a check running again restarts the settle window
    if (checks.length === 0 || pendingChecks.length || missing.length) {
      if (missing.length && checks.length && !pendingChecks.length) {
        noChecksSince ??= d.now();
        if (d.now() - noChecksSince >= o.noChecksGraceMs) return finish('refused', 'expected-check-missing', { head, pending: missing, detail: `expected check(s) never reported: ${missing.join(', ')}` });
      }
      if (elapsed >= o.timeoutMs) return timedOut();
      log(`${ref}: waiting on ${pendingChecks.length || missing.length || 'any'} check(s) for ${head.slice(0, 8)}`);
      await d.sleep(o.pollMs);
      continue;
    }
    if (bad.length) return finish('failed', 'check-failed', { head });

    // Every reported check is terminal, but a slower workflow may not have registered yet: the SET of names must hold still.
    const sig = checks.map((c) => c.name).sort().join('|');
    if (sig !== settleSig) { settleSig = sig; settleSince = d.now(); }
    if (d.now() - settleSince < o.settleMs) {
      if (elapsed >= o.timeoutMs) return timedOut();
      await d.sleep(o.pollMs);
      continue;
    }

    // Every check on this head is terminal, none disallowed-failing. Report mode stops here.
    if (!o.merge) {
      return finish('green', out.allowedFailures.length ? 'green-with-allowed-failures' : 'all-checks-passed', { head });
    }

    // Train: an audited head that was ever red is skipped BEFORE anything is mutated (no update-branch, no new CI run).
    if (o.train && !auditedHistoryClean) {
      const h = historyVerdict(repo ?? repoFromUrl(v.url ?? out.url), [auditedHead], allow, d);
      if (h.state === 'unmeasured') return finish('refused', 'attempts-unmeasured', { head, detail: `could not read every check-run attempt on ${h.sha.slice(0, 8)} (${h.error}); a red attempt cannot be ruled out` });
      if (h.state === 'red') return finish('failed', 'failed-then-rerun', { head, failures: h.red, detail: `${h.red.join(', ')} failed on ${h.sha.slice(0, 8)} in an earlier attempt; a green rerun does not clear a red head` });
      auditedHistoryClean = true;
    }

    const ms = v.mergeStateStatus;
    if (awaitingNewHeadFrom === head) { // update-branch accepted but the head has not moved yet
      if (d.now() - awaitSince > o.updateSettleMs) return finish('refused', 'update-branch-no-new-head', { head });
      if (elapsed >= o.timeoutMs) return timedOut();
      await d.sleep(o.pollMs);
      continue;
    }
    // Update a behind branch on GitHub and re-wait on the head that produces; null = updated (loop), else the refusal.
    const updateBranch = (why) => {
      if (out.updates >= o.maxUpdates) return finish('refused', 'behind-after-max-updates', { head });
      const u = d.gh(['pr', 'update-branch', ...prArgs(ref, repo)]);
      if (u.error || u.status !== 0) return finish('refused', 'update-branch-failed', { head, detail: String(u.stderr ?? u.error?.message ?? '').trim() });
      out.updates += 1; ownMove = true; awaitingNewHeadFrom = head; awaitSince = d.now();
      log(`${ref}: ${why}, update-branch #${out.updates}; re-waiting on the new head`);
      return null;
    };
    if (ms === 'BEHIND') {
      const refused = updateBranch('BEHIND');
      if (refused) return refused;
      await d.sleep(o.pollMs);
      continue;
    }
    if (ms === 'DIRTY') return finish('refused', 'conflicts', { head });
    if (ms === 'UNSTABLE') {
      if (failures.length === 0) return finish('refused', 'unstable-unexplained', { head, detail: 'mergeStateStatus is UNSTABLE but no failing check explains it' });
      // every failure is allowed (bad was empty) -> mergeable
    } else if (ms === 'BLOCKED' || ms === 'UNKNOWN' || ms == null) {
      blockedSince ??= d.now();
      if (d.now() - blockedSince >= o.blockedGraceMs) return finish('refused', ms === 'BLOCKED' ? 'blocked' : 'merge-state-unknown', { head, detail: `mergeStateStatus ${ms} after every check finished (review required, a required check not yet reported, or branch protection)` });
      if (elapsed >= o.timeoutMs) return timedOut();
      await d.sleep(o.pollMs);
      continue;
    } else if (ms !== 'CLEAN' && ms !== 'HAS_HOOKS') {
      return finish('refused', `merge-state-${String(ms).toLowerCase()}`, { head });
    }

    if (o.train) {
      const ghRepo = repo ?? repoFromUrl(v.url ?? out.url);
      // Behind, asked of GitHub itself: a base that does not require up-to-date branches reports CLEAN for a behind PR.
      const behind = readBehindBy(ghRepo, v.baseRefName, head, d);
      if (!behind.ok) return finish('refused', 'behind-unmeasured', { head, detail: `could not ask GitHub whether ${head.slice(0, 8)} is behind ${v.baseRefName ?? 'its base'} (${behind.error}); nothing measured is not current` });
      out.behindBy = behind.behindBy;
      out.testedBase = behind.baseSha;
      if (behind.behindBy > 0) {
        const refused = updateBranch(`${behind.behindBy} commit(s) behind ${v.baseRefName}`);
        if (refused) return refused;
        await d.sleep(o.pollMs);
        continue;
      }
      // A rerun may diagnose, never clear: every attempt on the audited head and on the head about to merge.
      const h = historyVerdict(ghRepo, [auditedHead, head], allow, d);
      if (h.state === 'unmeasured') return finish('refused', 'attempts-unmeasured', { head, detail: `could not read every check-run attempt on ${h.sha.slice(0, 8)} (${h.error}); a red attempt cannot be ruled out` });
      if (h.state === 'red') return finish('failed', 'failed-then-rerun', { head, failures: h.red, detail: `${h.red.join(', ')} failed on ${h.sha.slice(0, 8)} in an earlier attempt; a green rerun does not clear a red head` });
    }

    const squash = cleanSquashBody(ref, repo, repo ?? repoFromUrl(v.url ?? out.url), d);
    if (squash.error) return finish('refused', 'coauthor-check-failed', { head, detail: `could not check the squash body for AI co-author lines (${squash.error}); retry` });
    const m = withBodyFile(squash.body, (bodyArgs) => d.gh(['pr', 'merge', ...prArgs(ref, repo), '--squash', '--match-head-commit', head, ...bodyArgs]));
    if (m.error || m.status !== 0) {
      const err = String(m.stderr ?? m.error?.message ?? '').trim();
      return finish('refused', /head|match|expected/i.test(err) ? 'head-moved' : 'merge-rejected', { head, detail: err.split('\n')[0] });
    }
    const after = readView(ref, repo, d);
    if (!after.ok) return finish('merge-unconfirmed', 'merge-unconfirmed', { head, detail: `gh pr merge succeeded but the PR could not be read back (${after.error}); check its state before acting` });
    const mergeCommit = after.view.mergeCommit?.oid ?? null;
    if (after.view.state !== 'MERGED') {
      // auto-merge queues are not used here: a merge that did not land is not a merge
      return finish('refused', 'merge-not-confirmed', { head, detail: `state is ${after.view.state} after gh pr merge` });
    }
    finish('merged', 'merged', { head, merged: true, mergeCommit });
    if (o.train) {
      // A base that does not require up-to-date branches can move between our compare and our merge: DETECT it (plan 5a).
      const parents = mergeCommit ? commitParents(d, repo ?? repoFromUrl(v.url ?? out.url), mergeCommit) : null;
      const actual = parents?.[0] ?? null;
      if (!actual) out.landedBase = { state: 'unmeasured', tested: out.testedBase ?? null };
      else if (actual !== out.testedBase) out.landedOnUntestedBase = { tested: out.testedBase ?? null, actual };
      else out.landedBase = { state: 'tested', sha: actual };
      // The pre-merge read cannot see a failure posted between it and the merge: read both histories again now (plan 4).
      const h = historyVerdict(repo ?? repoFromUrl(v.url ?? out.url), [auditedHead, head], allow, d);
      if (h.state !== 'clean') out.postMergeHistory = h;
      // Where it landed: the merged PR must still name the base the train locked (a retarget between read and merge).
      if (after.view.baseRefName !== lockedBase) out.landedOnOtherBranch = { expected: lockedBase, actual: after.view.baseRefName ?? null };
    }
    if (o.deployWait) out.deploy = await waitForDeploy(out, v.url ?? out.url, o, d);
    return out;
  }
}

/**
 * The ever-red verdict over several heads' full histories: the first head that is red or unreadable decides.
 * @returns {{state: 'clean'} | {state: 'red', sha: string, red: string[]} | {state: 'unmeasured', sha: string, error: string}}
 */
function historyVerdict(repo, shas, allow, d) {
  for (const sha of [...new Set(shas.filter(Boolean))]) {
    const a = readAllAttempts(repo, sha, d);
    if (!a.ok) return { state: 'unmeasured', sha, error: a.error };
    const red = classifyAttempts(a.runs, a.statuses, allow);
    if (red.length) return { state: 'red', sha, red };
  }
  return { state: 'clean' };
}

/** True when `to` is a two-parent merge commit with `from` as a parent: the shape `update-branch` produces. Unverifiable counts as NOT ours. */
function isOwnUpdate(d, url, from, to, strict = null) {
  const repo = repoFromUrl(url);
  if (!repo) return false;
  const ps = commitParents(d, repo, to);
  if (!ps) return false;
  // update-branch merges the base into the PR branch: TWO parents, one of them the old head. A plain push has one.
  if (!strict) return ps.length >= 2 && ps.includes(from);
  // Train (strict): EXACTLY [old head, a commit the base branch contains] - the shape update-branch makes, not merely ancestry.
  return ps.length === 2 && ps[0] === from && containedInBase(d, repo, ps[1], strict.base);
}

/** After a merge: wait for check run `o.deployWait` on the merge commit. Never changes whether the merge happened. */
export async function waitForDeploy(out, url, o, d) {
  const repo = repoFromUrl(url);
  const sha = out.mergeCommit;
  if (!repo || !sha) return { name: o.deployWait, state: 'unmeasured', reason: 'no repo or merge commit to read check runs from' };
  const started = d.now();
  let errors = 0; let lastError = '';
  for (;;) {
    const r = d.gh(['api', '--paginate', `repos/${repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | {name,status,conclusion}']);
    let run = null;
    if (r.error || r.status !== 0) {
      errors += 1; lastError = String(r.stderr ?? r.error?.message ?? '').trim().split(/\r?\n/)[0] || `gh exited ${r.status}`;
      if (errors >= MERGE_RE_READ_TRIES) return { name: o.deployWait, state: 'unmeasured', reason: `gh api failed ${errors}x: ${lastError}` };
    } else {
      errors = 0;
      for (const line of String(r.stdout).split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { const c = JSON.parse(line); if (c.name === o.deployWait) run = c; } catch { lastError = 'unparseable check-run line'; }
      }
    }
    if (run && run.status === 'completed') {
      return { name: o.deployWait, state: PASS.has(String(run.conclusion).toUpperCase()) ? 'pass' : 'fail', conclusion: run.conclusion };
    }
    if (d.now() - started >= o.deployTimeoutMs) {
      return { name: o.deployWait, state: 'timeout', reason: run ? `still ${run.status}` : `check run never appeared on the merge commit${lastError ? ` (${lastError})` : ''}` };
    }
    await d.sleep(o.pollMs);
  }
}

/**
 * Serial queue, one PR at a time. Report mode visits every PR (reading is independent). Merge mode stops at the first PR
 * that does not merge, because the next one was about to be rebased onto it: the rest are `not-attempted`, never silently
 * skipped. With `continueOnFail` (train mode) a PR that does not merge is reported with its reason and the NEXT PR is
 * processed: each is judged against the destination as it is after the previous merge, never against a plan made up front.
 * An entry may be `{pr, head}`: `head` pins THAT PR (its audited commit), as `expectHead` does for one PR.
 * @param {Array<string|number|{pr: string|number, head: string|null}>} refs
 */
export async function runQueue(refs, options, d) {
  const results = [];
  let stopped = null;
  for (const entry of refs) {
    const isPinned = entry !== null && typeof entry === 'object';
    const ref = isPinned ? entry.pr : entry;
    if (options.merge && !options.continueOnFail && results.length && !results[results.length - 1].ok) {
      results.push({ pr: ref, ok: false, merged: false, verdict: 'not-attempted', reason: 'an earlier PR in the queue did not merge' });
      continue;
    }
    // A train STOPS at a merged-unverified PR: the base may already need investigating or a revert, so nothing more lands on it.
    if (stopped) {
      results.push({ pr: ref, ok: false, merged: false, verdict: 'not-attempted', reason: `PR ${stopped} merged unverified or unconfirmed; establish its state and resolve it, then start a new train for the rest` });
      continue;
    }
    const opts = isPinned && entry.head ? { ...options, expectHead: entry.head } : options;
    const r = await processPr(ref, opts, d);
    // A merge GitHub accepted but that could not be read back may have landed: its state is unknown, so the train stops too.
    if (options.continueOnFail && (isMergedUnverified(r) || r.verdict === 'merge-unconfirmed')) {
      stopped = r.number ?? ref;
      (d.log ?? (() => {}))(`${ref}: ${r.verdict === 'merge-unconfirmed' ? 'merge UNCONFIRMED' : 'merged UNVERIFIED'}; the train stops here`);
    } else if (options.continueOnFail && !r.ok) {
      (d.log ?? (() => {}))(`${ref}: skipped (${r.reason ?? r.verdict}); the train continues with the next PR`);
    }
    results.push(r);
  }
  return results;
}

/**
 * A train merge whose base cannot be shown to be the one its CI ran against: it moved under the merge, or could not be read.
 * The merge happened (verdict stays `merged`), but the run must not read as clean (plan decision 5a).
 */
export const isMergedUnverified = (r) => Boolean(r?.merged && (r.landedOnUntestedBase || r.landedBase?.state === 'unmeasured' || r.postMergeHistory || r.landedOnOtherBranch));

/**
 * What to do about a merged-unverified PR, one line per cause, each against the evidence that settles THAT cause.
 * @returns {string[]}
 */
export function remediationLines(r) {
  const sq = r.mergeCommit ? String(r.mergeCommit) : 'the squash commit (sha unread: find it on the base branch)';
  const out = [];
  // A red found after landing is already a red head: no later green run clears it (a rerun may diagnose, never clear).
  if (r.postMergeHistory?.state === 'red') out.push(`a failure was observed in the history of ${String(r.postMergeHistory.sha)} after the merge (when it ran is not established); a green run on ${sq} does not clear it. Investigate that check, then revert ${sq} or land a fix forward`);
  // Unreadable history: a green squash run cannot say whether an earlier attempt failed, so recover the history itself.
  if (r.postMergeHistory?.state === 'unmeasured') out.push(`recover the full check history of ${String(r.postMergeHistory.sha)} (check-runs?filter=all and statuses); if it shows a failure, or cannot be recovered, escalate and revert ${sq}`);
  if (r.landedOnOtherBranch) out.push(`${sq} landed on ${r.landedOnOtherBranch.actual ?? 'an unread branch'}, not ${r.landedOnOtherBranch.expected}: revert it there and re-land the PR on the intended base`);
  if (r.landedOnUntestedBase || r.landedBase?.state === 'unmeasured') out.push(`get CI for the squash commit ${sq} itself (its push run on the base branch); if that run is red, revert it. A later tip's CI includes other commits and is not attributable to this PR: investigate before reverting on it`);
  return out;
}

/** Exit code for a result set: 1 any failed/refused/merged-unverified, else 3 any timeout, else 0. A failed deploy is a 1. */
export function exitCodeFor(results) {
  // not-attempted is a consequence of an earlier entry, which is counted on its own
  const bad = (r) => (!r.ok && r.verdict !== 'timeout' && r.verdict !== 'not-attempted') || r.deploy?.state === 'fail' || isMergedUnverified(r);
  if (results.some(bad)) return 1;
  if (results.some((r) => r.verdict === 'timeout' || r.deploy?.state === 'timeout' || r.deploy?.state === 'unmeasured')) return 3;
  return 0;
}

/** The text a `/cycle` done report or a `/ship-checked` summary pastes: one line per PR, one per check. */
export function renderReport(results) {
  const lines = [];
  for (const r of results) {
    const head = r.head ? ` @ ${String(r.head).slice(0, 8)}` : '';
    lines.push(`PR ${r.number ?? r.pr}${head}: ${String(r.verdict).toUpperCase()}${r.reason && r.reason !== r.verdict ? ` (${r.reason})` : ''}`);
    for (const c of r.checks ?? []) lines.push(`  ${c.state === 'pass' ? 'pass' : c.state === 'fail' ? (c.allowed ? 'FAIL (allowed)' : 'FAIL') : 'PENDING'}  ${c.name}${c.conclusion ? ` [${c.conclusion}]` : ''}`);
    if (r.verdict === 'timeout' && r.pending?.length) lines.push(`  still pending: ${r.pending.join(', ')}`);
    if (r.detail) lines.push(`  ${r.detail}`);
    if (r.headChanges?.length) lines.push(`  head moved ${r.headChanges.length}x (${r.updates ? `${r.updates} by update-branch` : 'not by us'})`);
    if (r.merged) lines.push(`  merged ${r.mergeCommit ? String(r.mergeCommit).slice(0, 8) : ''}`.trimEnd());
    if (r.landedOnUntestedBase) lines.push(`  LANDED ON AN UNTESTED BASE: CI ran against ${String(r.landedOnUntestedBase.tested).slice(0, 8)}, the merge landed on ${String(r.landedOnUntestedBase.actual).slice(0, 8)} (the base moved; it does not require up-to-date branches)`);
    if (r.landedBase?.state === 'unmeasured') lines.push('  LANDED BASE UNMEASURED: the parent of the merge commit could not be read, so its CI base is unverified');
    if (r.postMergeHistory?.state === 'red') lines.push(`  RED AFTER LANDING: ${r.postMergeHistory.red.join(', ')} reported a failure on ${String(r.postMergeHistory.sha).slice(0, 8)} after the pre-merge read`);
    if (r.postMergeHistory?.state === 'unmeasured') lines.push(`  HISTORY UNMEASURED AFTER LANDING: ${r.postMergeHistory.error}`);
    if (r.landedOnOtherBranch) lines.push(`  LANDED ON ANOTHER BRANCH: the PR was retargeted to ${r.landedOnOtherBranch.actual ?? '(unreadable)'} before the merge; the train locked ${r.landedOnOtherBranch.expected}`);
    if (isMergedUnverified(r)) for (const line of remediationLines(r)) lines.push(`  remediation: ${line}`);
    if (r.deploy) lines.push(`  deploy ${r.deploy.name}: ${r.deploy.state}${r.deploy.reason ? ` (${r.deploy.reason})` : ''}`);
  }
  return lines.join('\n');
}
