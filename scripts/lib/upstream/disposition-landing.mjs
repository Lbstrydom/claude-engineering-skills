/**
 * @fileoverview Land a closure-disposition ledger entry on `origin/main` through
 * a pull request, without ever touching the invoking checkout's working tree.
 *
 * WHY. `upstream fix|wont-fix` used to write the entry into
 * `scripts/upstream-dispositions.json` of whatever checkout it ran in and print
 * "origin/main does not carry this entry yet". Nothing landed it. On 2026-12-05
 * the main checkout held 9 such entries accumulated over weeks, 8 never
 * committed: the store said "closed" while the committed ledger had no entry,
 * and the uncommitted bytes sat mixed into the user's own working set.
 *
 * WHAT. The entry is written in a throwaway worktree cut from the freshly
 * fetched `origin/main`, committed alone (that one file), pushed on its own
 * branch and opened as a PR. The invoking checkout is never read for its ledger
 * and never written. The PR is NEVER merged or auto-merged here: a human or the
 * coordinator merges it.
 *
 * FAIL LOUD. Every step that can fail throws `code: 'LANDING_FAILED'`. The
 * caller runs this BEFORE the store transition, so a failure leaves the store
 * untouched; success is never reported while the entry exists only locally.
 *
 * Plan: docs/plans/upstream-disposition-pr-landing.md.
 *
 * The PR opens as a DRAFT so it cannot be merged in the window before the store transition. `finalizeLanding`
 * marks it ready once the store write succeeded, or closes it (deleting the branch this call created) when it did not.
 *
 * @module scripts/lib/upstream/disposition-landing
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { spawnRunner, ok, why } from '../sync-base-lag.mjs';
import {
  DISPOSITION_LEDGER_PATH, LANDING_BASE_REF, assessDispositionLanding, readLedgerEntriesAtRef,
  upsertDispositionLedgerEntry,
} from './disposition-ledger.mjs';

const BASE_BRANCH = 'main';
const NET_TIMEOUT_MS = 120_000;
const LOCAL_TIMEOUT_MS = 30_000;

function landingError(message) {
  const err = new Error(message);
  err.code = 'LANDING_FAILED';
  return err;
}

/** The last http(s) URL in `gh pr create`'s stdout, or null. PURE. */
export function parsePrUrl(stdout) {
  const urls = String(stdout ?? '').match(/https?:\/\/\S+/g);
  return urls ? urls[urls.length - 1] : null;
}

/** Branch name for one entry's landing PR. PURE; `stamp` is injected for tests. */
export function landingBranchName(issueId, stamp) {
  return `chore/upstream-disposition-${String(issueId).slice(0, 8)}-${stamp}`;
}

function prText(entry) {
  const short = String(entry.issueId).slice(0, 8);
  const disp = `${entry.disposition.kind}:${entry.disposition.value}`;
  return {
    title: `chore(upstream): record ${short} disposition (${entry.state})`,
    body: [
      `Records the closure disposition for upstream report \`${entry.issueId}\` in \`${DISPOSITION_LEDGER_PATH}\`.`,
      '',
      `- state: \`${entry.state}\``,
      `- disposition: \`${disp.replace(/`/g, "'")}\``,
      '',
      'Opened by `cross-skill.mjs upstream fix|wont-fix` from a throwaway worktree cut from origin/main, so it carries',
      'this one file and nothing from the closer\'s own working set. Not auto-merged: until it lands,',
      '`upstream:reconcile:gate` reports this issue as a pending landing on every push.',
    ].join('\n'),
  };
}

/**
 * Land `entry` on origin/main via a PR.
 *
 * @param {object} args
 * @param {string} args.repoRoot the invoking checkout (used for git plumbing only; its working tree is never touched)
 * @param {{issueId: string, state: string, disposition: {kind: string, value: string}, storeFingerprint: string|null}} args.entry
 * @param {typeof spawnRunner} [args.run] injectable process runner
 * @param {string} [args.tmpBase]
 * @param {string} [args.stamp] branch-name suffix (injectable for tests)
 * @returns {Promise<{outcome: 'pr-opened'|'already-landed', prUrl: string|null, branch: string|null, path: string, base: string}>}
 * @throws {Error} `code: 'LANDING_FAILED'`
 */
export async function landDispositionEntry({
  repoRoot, entry, run = spawnRunner, tmpBase = os.tmpdir(),
  stamp = `${new Date().toISOString().replace(/\D/g, '').slice(0, 17)}-${process.pid}`,
}) {
  const git = (args, cwd, timeoutMs = LOCAL_TIMEOUT_MS) => run('git', args, { cwd, timeoutMs });
  const need = (r, step) => { if (!ok(r)) throw landingError(`${step} failed: ${why(r)}`); return r; };
  const base = { path: DISPOSITION_LEDGER_PATH, base: 'origin/main' };

  need(git(['fetch', 'origin', `+refs/heads/${BASE_BRANCH}:${LANDING_BASE_REF}`], repoRoot, NET_TIMEOUT_MS),
    'git fetch origin main (needed so the entry is cut from the current base)');

  const baseLedger = readLedgerEntriesAtRef({ ref: LANDING_BASE_REF, repoRoot });
  const landing = assessDispositionLanding({ entry, baseLedger });
  if (landing.landed === true) return { outcome: 'already-landed', prUrl: null, branch: null, ...base };
  // Ownership guard: this module opens a PR against whatever `origin` is. A checkout whose origin has no ledger at all (a
  // consumer repo) would get a PR that CREATES a ledger there, in the wrong repository.
  if (baseLedger.status === 'absent') {
    throw landingError('origin/main carries no scripts/upstream-dispositions.json, so this checkout is not the repository that owns the ledger. '
      + 'Run `upstream fix|wont-fix` from a claude-engineering-skills checkout.');
  }
  if (landing.landed === null) throw landingError(`cannot tell whether origin/main carries this entry: ${landing.reason}`);

  // IDEMPOTENT RETRY: a lost `gh pr create` response, or a crash after it, leaves a PR a re-run would duplicate. An open PR
  // with this exact title IS this entry's landing, so reuse it (finalizeLanding then readies or closes it as usual). A list
  // failure is not fatal: the worst case is the duplicate this guard exists to avoid, which merges as a trivial no-op.
  const { title: existingTitle } = prText(entry);
  const listed = run('gh', ['pr', 'list', '--state', 'open', '--base', BASE_BRANCH, '--search', `"${existingTitle}" in:title`,
    '--json', 'url,title,headRefName,isDraft', '--limit', '20'], { cwd: repoRoot, timeoutMs: NET_TIMEOUT_MS });
  if (ok(listed)) {
    let prs = [];
    try { prs = JSON.parse(listed.stdout || '[]'); } catch { /* unparseable: treat as none */ }
    const hit = Array.isArray(prs) ? prs.find((p) => p?.title === existingTitle && p?.url) : null;
    if (hit) return { outcome: 'pr-opened', prUrl: hit.url, branch: hit.headRefName ?? null, reused: true, reusedWasDraft: hit.isDraft !== false, ...base };
  }

  const tmp = fs.mkdtempSync(path.join(tmpBase, 'upstream-disposition-'));
  const wt = path.join(tmp, 'wt');
  const branch = landingBranchName(entry.issueId, stamp);
  let pushed = false;
  let branchCreated = false; // only a branch THIS call created may be deleted
  try {
    need(git(['worktree', 'add', '--detach', wt, LANDING_BASE_REF], repoRoot), 'git worktree add');
    need(git(['checkout', '-b', branch], wt), `git checkout -b ${branch}`);
    branchCreated = true;
    // The shared writer, aimed at the throwaway tree: a malformed ledger on origin/main throws LEDGER_MALFORMED here.
    await upsertDispositionLedgerEntry(wt, entry);
    need(git(['add', '--', DISPOSITION_LEDGER_PATH], wt), 'git add');
    const { title, body } = prText(entry);
    // --no-verify: the throwaway tree has no node_modules, so repo hooks cannot run there. The one file is validated by
    // `upstream:coverage:gate` in CI on the PR.
    need(git(['commit', '--no-verify', '-q', '-m', title, '--', DISPOSITION_LEDGER_PATH], wt), 'git commit');
    need(git(['push', '--no-verify', 'origin', `${branch}:${branch}`], wt, NET_TIMEOUT_MS), `git push origin ${branch}`);
    pushed = true;
    const pr = run('gh', ['pr', 'create', '--draft', '--base', BASE_BRANCH, '--head', branch, '--title', title, '--body', body],
      { cwd: wt, timeoutMs: NET_TIMEOUT_MS });
    if (!ok(pr)) {
      throw landingError(`gh pr create failed: ${why(pr)}. Branch ${branch} IS pushed to origin. `
        + `Check \`gh pr list --head ${branch}\` first (the PR may exist though the response was lost); if it does not, open it as a DRAFT `
        + `(gh pr create --draft --base ${BASE_BRANCH} --head ${branch}), never as a ready PR, because the store has not closed this report. `
        + 'Or re-run the command once \`gh auth status\` shows the right account (a re-run reuses an open PR of the same title)');
    }
    const prUrl = parsePrUrl(pr.stdout);
    if (!prUrl) throw landingError(`gh pr create printed no URL (branch ${branch} is pushed): ${String(pr.stdout).trim()}`);
    return { outcome: 'pr-opened', prUrl, branch, ...base };
  } catch (err) {
    if (!pushed || err.code === 'LANDING_FAILED') throw err;
    throw landingError(err.message);
  } finally {
    // Cleanup never throws over the real outcome. The local branch lives in the shared repo's refs, so it is removed too.
    git(['worktree', 'remove', '--force', wt], repoRoot);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    git(['worktree', 'prune'], repoRoot);
    if (branchCreated) git(['branch', '-D', branch], repoRoot);
  }
}

/**
 * Settle the landing PR once the store transition's outcome is known.
 *
 * - store ok: `gh pr ready` (a draft cannot be merged). A failure THROWS `LANDING_FAILED`: the store row is closed and the
 *   entry sits in a draft nobody was told to merge, which is the defect this module exists to remove.
 * - store outcome unknown (`ambiguous`, a thrown write): the draft is left alone and the notice says how to settle it.
 * - store failed: `gh pr close --delete-branch`, best effort. A PR for a closure the store refused must never be mergeable
 *   (the reconcile gate would read ledger-ahead-of-store). Reports `closed: false` when it could not.
 *
 * @param {{repoRoot: string, landing: {outcome: string, prUrl: string|null}, storeOk: boolean, run?: typeof spawnRunner}} args
 * @returns {{prState: 'none'|'ready'|'closed'|'close-failed'|'draft-ambiguous'|'reused-untouched'}}
 */
export function finalizeLanding({ repoRoot, landing, storeOk, ambiguous = false, run = spawnRunner }) {
  if (landing?.outcome !== 'pr-opened' || !landing.prUrl) return { prState: 'none' };
  // A THROWN store write is not proof the row did not move (a commit whose response was lost). Closing the only PR that
  // carries the entry would then leave the store closed with nothing landing. Leave the draft for a human to settle.
  if (ambiguous) return { prState: 'draft-ambiguous' };
  // A REUSED PR was opened by an earlier run, not this one: it may already be ready and awaiting merge (the row closed on that
  // run). Never close it or delete its branch on this run's store outcome; readying an already-ready PR is a no-op.
  if (landing.reused && !storeOk) return { prState: 'reused-untouched' };
  if (storeOk) {
    const r = run('gh', ['pr', 'ready', landing.prUrl], { cwd: repoRoot, timeoutMs: NET_TIMEOUT_MS });
    if (!ok(r)) {
      throw landingError(`the store row is closed but marking ${landing.prUrl} ready failed: ${why(r)}. It is still a DRAFT: run `
        + `gh pr ready ${landing.prUrl}`);
    }
    return { prState: 'ready' };
  }
  const r = run('gh', ['pr', 'close', landing.prUrl, '--delete-branch', '--comment',
    'Closed unmerged: the store transition for this closure did not succeed, so this entry must not land.'],
  { cwd: repoRoot, timeoutMs: NET_TIMEOUT_MS });
  return { prState: ok(r) ? 'closed' : 'close-failed' };
}
