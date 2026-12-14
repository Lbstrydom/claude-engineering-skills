/**
 * @fileoverview "Can any pull still deliver this stale base?" — the sync-PR oracle behind decideAction's rule 2c
 * (lib/sync-divergence.mjs), plus the read-only gh it asks through.
 *
 * Upstream report 137f312d (storyline, 2026-12-05): two sync PRs were CLOSED unmerged; the gitignored manifest kept their hashes
 * while main kept the earlier bytes, and every later sync refused those files as `diverged-stale-checkout` with a "merge and pull"
 * remedy that could never work. Git cannot tell a closed sync PR from an open or merged one (`sync:pr` keeps the branch), so this
 * module asks GitHub, and every unanswered question is `unknown`, which keeps the refusal. Plan:
 * docs/plans/sync-closed-sync-pr-adoption.md.
 *
 * Its own module, not sync-divergence.mjs or sync-pr.mjs: sync-pr.mjs imports sync-divergence.mjs, so the gh fallback (which needs
 * sync-pr.mjs's parsers) living in sync-divergence.mjs would be an import cycle; and both of those files sit at the 1000-line ratchet.
 *
 * @module scripts/lib/sync-pr-state
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from './child-process.mjs';

import { sanitizeGitEnv } from './git-env-sanitize.mjs';
import { SYNC_BRANCH_PREFIX, SYNC_PR_STATE } from './sync-divergence.mjs';
import { isRepoNotResolvable, parseGhAccounts } from './sync-pr.mjs';
import { ok, spawnRunner } from './sync-base-lag.mjs';

/** @typedef {import('./sync-base-lag.mjs').Runner} Runner */

/** A sync branch names ONE bundle sha, so its honest PR population is 1-2: a full page is never read as complete. */
export const SYNC_PR_HEAD_LIST_LIMIT = 50;
export const SYNC_PR_OPEN_LIST_LIMIT = 100;
/** Per-target bounds (plan §The sync-PR oracle): distinct (branch, tip) pairs asked, and each gh call's SIGKILL timeout. */
export const SYNC_PR_MAX_PAIRS = 8;
export const SYNC_PR_GH_TIMEOUT_MS = 20_000;
/** The whole target's gh work (every oracle call, across refs): a bounded optional diagnostic, never minutes of a sync. */
export const SYNC_PR_DEADLINE_MS = 60_000;
/** Pinned on every call: an inherited `GH_HOST` must not redirect the evidence to another GitHub instance (code audit R4). */
export const GITHUB_HOST = 'github.com';

const parseJsonArray = (text) => {
  try { const v = JSON.parse(String(text ?? '')); return Array.isArray(v) ? v : null; } catch { return null; }
};
const GH_PR_STATES = new Set(['OPEN', 'MERGED', 'CLOSED']);

/**
 * `https://github.com/o/r(.git)`, `git@github.com:o/r.git` or `ssh://git@github.com/o/r` → `o/r`; anything else (another host, a
 * path with extra segments, no remote) → null. PURE. The oracle passes this to EVERY gh call as `--repo`, so an inherited `GH_REPO`
 * or a fork's same-named branch can never answer for a repository other than the one whose `origin` the base-lag check measured.
 * @param {string|null|undefined} url
 * @returns {string|null}
 */
export function githubSlugFromRemote(url) {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * The consumer's GitHub `owner/repo`, from the configured `remote.origin.url`; null when it cannot be mapped unambiguously. IMPURE.
 * Git applies `url.*.insteadOf` when it FETCHES, and the base-lag check measured freshness through that fetch, so the EFFECTIVE url
 * (`git remote get-url`) must agree: if it names a different GitHub repository the evidence would come from two repositories → null.
 * An effective url that is not on GitHub at all (a local mirror or bare repo) is a transport detail and does not veto the configured one.
 */
export function resolveOriginSlug(repoRoot) {
  const git = (args) => spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf-8', windowsHide: true, env: sanitizeGitEnv(process.env) });
  const raw = git(['config', '--get', 'remote.origin.url']);
  const slug = !raw.error && raw.status === 0 ? githubSlugFromRemote(raw.stdout) : null;
  if (!slug) return null;
  const eff = git(['remote', 'get-url', 'origin']);
  if (eff.error || eff.status !== 0) return null;
  const effSlug = githubSlugFromRemote(eff.stdout);
  return effSlug && effSlug.toLowerCase() !== slug.toLowerCase() ? null : slug;
}

/**
 * `gh pr list --head <branch> --state all --json number,state,headRefOid,isCrossRepository` → the state of the PR(s) whose head
 * is EXACTLY `tip`. PURE. Fork PRs never count as the carrier (a fork can reuse the branch name). Fail closed: a full page,
 * unparseable output, ANY row missing a required field (a discarded malformed OPEN row must not let a CLOSED one win), or no PR
 * for this tip is `unknown` — a pushed branch with no PR proves nothing. OPEN outranks MERGED outranks CLOSED.
 *
 * @param {string} text
 * @param {{tip: string, limit?: number}} opts
 * @returns {{state: string, number: number|null}}
 */
export function classifyHeadPrs(text, { tip, limit = SYNC_PR_HEAD_LIST_LIMIT }) {
  const unknown = { state: SYNC_PR_STATE.UNKNOWN, number: null };
  const rows = parseJsonArray(text);
  if (!rows || rows.length >= limit) return unknown;
  const valid = (r) => r && Number.isInteger(r.number) && GH_PR_STATES.has(r.state) && typeof r.headRefOid === 'string' && typeof r.isCrossRepository === 'boolean';
  if (!rows.every(valid)) return unknown;
  const mine = rows.filter((r) => r.isCrossRepository === false && r.headRefOid === tip);
  const pick = (s) => mine.filter((r) => r.state === s).map((r) => r.number).sort((a, b) => a - b)[0];
  for (const [ghState, state] of [['OPEN', SYNC_PR_STATE.OPEN], ['MERGED', SYNC_PR_STATE.MERGED], ['CLOSED', SYNC_PR_STATE.CLOSED]]) {
    const n = pick(ghState);
    if (n !== undefined) return { state, number: n };
  }
  return unknown;
}

/**
 * `gh pr list --state open --json number,headRefName,isCrossRepository` → the open `chore/sync-*` PR numbers (FORK PRs INCLUDED:
 * a fork PR can carry the same sync commit and still merge), ascending, or `null` when the answer cannot be read as complete
 * (unparseable, a full page, or ANY row missing a required field). PURE.
 *
 * @param {string} text
 * @param {{limit?: number}} [opts]
 * @returns {number[]|null}
 */
export function listOpenSyncPrs(text, { limit = SYNC_PR_OPEN_LIST_LIMIT } = {}) {
  const rows = parseJsonArray(text);
  if (!rows || rows.length >= limit) return null;
  if (!rows.every((r) => r && Number.isInteger(r.number) && typeof r.headRefName === 'string' && typeof r.isCrossRepository === 'boolean')) return null;
  return rows.filter((r) => r.headRefName.startsWith(SYNC_BRANCH_PREFIX)).map((r) => r.number).sort((a, b) => a - b);
}

/**
 * "Can any pull still deliver this stale base?" — asked of a `staleSyncRef` (see `findUnabsorbedSyncBase`). IMPURE (git + gh);
 * never throws. Returns `closed` ONLY when all three hold (plan docs/plans/sync-closed-sync-pr-adoption.md):
 *
 *  (c) `baseFresh` — the base-lag check MEASURED this checkout on its base branch and current with origin (or fast-forwarded it),
 *      so anything MERGED on origin is already in HEAD. Not established → `unknown`, and gh is never asked.
 *  (c2) GitHub ITSELF agrees: its default-branch head (`gh api repos/<slug>/commits/HEAD`) is an ancestor of this checkout's HEAD. The
 *      base-lag fetch may have gone through a mirror (`url.*.insteadOf`), whose freshness says nothing about GitHub's; this closes that.
 *  (a) the ref's own PR — the non-fork PR whose head is exactly the ref's tip commit — is CLOSED (never OPEN, never MERGED).
 *      `sync:pr` keeps a closed sync branch, so git alone cannot tell CLOSED from OPEN; GitHub can.
 *  (b) no sync PR (fork or not) is open on the repo at all. A remote-only branch this checkout never fetched could carry the same
 *      base; an open one anywhere is `open-unrelated` (inspect it — never "merge it": it may carry unrelated work, as #658/#659 did).
 *
 * Every gh call names host AND repository explicitly (`--repo github.com/<slug>`, `api --hostname github.com`; the slug comes from
 * the consumer's `origin`, which only maps github.com remotes); no resolvable slug → `unknown`.
 * Remote-tracking refs (`origin/chore/sync-x`) are asked by branch name. Cached per target: refs' tips, (b) once, (a) per
 * (branch, tip); at most `maxPairs` distinct pairs, and an overall `deadlineMs` for the whole target's gh work, after which every
 * further question is `unknown`. Every gh call also carries its own timeout. The result carries `repo` for the remedy text.
 *
 * @param {{repoRoot: string, gh: (args: string[], opts?: {timeoutMs?: number}) => {status: number|null, stdout: string, stderr?: string, error?: Error},
 *   baseFresh: boolean, repoSlug?: string|null, maxPairs?: number, timeoutMs?: number, deadlineMs?: number, now?: () => number}} opts
 *   — `gh` is injected (`syncPrOracleForTarget` passes `createTokenFallbackGh`); `repoSlug` defaults to `resolveOriginSlug(repoRoot)`
 * @returns {{stateOf: (ref: string) => {state: string, number: number|null, repo: string|null}}}
 */
export function createSyncPrOracle({
  repoRoot, gh, baseFresh, repoSlug, maxPairs = SYNC_PR_MAX_PAIRS, timeoutMs = SYNC_PR_GH_TIMEOUT_MS,
  deadlineMs = SYNC_PR_DEADLINE_MS, now = Date.now,
}) {
  let slug; // resolved lazily: a target with no stale ref never pays the `git remote` call
  const slugOf = () => (slug === undefined ? (slug = repoSlug === undefined ? resolveOriginSlug(repoRoot) : repoSlug) : slug);
  const unknown = () => ({ state: SYNC_PR_STATE.UNKNOWN, number: null, repo: slugOf() });
  const pairs = new Map();
  const tips = new Map();
  let openSync; // undefined = not asked yet; null = could not be read
  let startedAt = null;
  const call = (args) => {
    startedAt ??= now();
    if (now() - startedAt > deadlineMs) return null; // the target's whole gh budget is spent: every further question is unknown
    try {
      const r = gh(args, { timeoutMs, deadlineAt: startedAt + deadlineMs });
      return !r || r.error || r.status !== 0 ? null : String(r.stdout ?? '');
    } catch { return null; }
  };
  let headFresh; // undefined = not asked yet; true | false per target
  const githubHeadIsAncestor = () => {
    if (headFresh !== undefined) return headFresh;
    const out = call(['api', '--hostname', GITHUB_HOST, `repos/${slugOf()}/commits/HEAD`]);
    let sha = null;
    try { sha = JSON.parse(out ?? '').sha; } catch { sha = null; }
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return (headFresh = false);
    const r = spawnSync('git', ['-C', repoRoot, 'merge-base', '--is-ancestor', sha, 'HEAD'], { windowsHide: true, env: sanitizeGitEnv(process.env) });
    return (headFresh = !r.error && r.status === 0); // 1 = GitHub is ahead, 128 = the commit is not even local: both mean not fresh
  };
  const tipOf = (ref) => {
    if (tips.has(ref)) return tips.get(ref);
    const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
      { encoding: 'utf-8', windowsHide: true, env: sanitizeGitEnv(process.env) });
    const tip = !r.error && r.status === 0 ? r.stdout.trim() || null : null;
    tips.set(ref, tip);
    return tip;
  };
  return {
    stateOf(ref) {
      if (baseFresh !== true || typeof ref !== 'string' || !slugOf()) return unknown();
      const at = ref.indexOf(SYNC_BRANCH_PREFIX);
      if (at < 0) return unknown();
      const branch = ref.slice(at);
      const tip = tipOf(ref);
      if (!tip) return unknown();
      const key = `${branch}@${tip}`;
      if (pairs.has(key)) return pairs.get(key);
      if (pairs.size >= maxPairs) return unknown();
      if (!githubHeadIsAncestor()) return unknown();
      const head = call(['pr', 'list', '--repo', `${GITHUB_HOST}/${slugOf()}`, '--head', branch, '--state', 'all', '--limit', String(SYNC_PR_HEAD_LIST_LIMIT),
        '--json', 'number,state,headRefOid,isCrossRepository']);
      let verdict = head === null ? unknown() : { ...classifyHeadPrs(head, { tip }), repo: slugOf() };
      if (verdict.state === SYNC_PR_STATE.CLOSED) {
        if (openSync === undefined) {
          const open = call(['pr', 'list', '--repo', `${GITHUB_HOST}/${slugOf()}`, '--state', 'open', '--limit', String(SYNC_PR_OPEN_LIST_LIMIT),
            '--json', 'number,headRefName,isCrossRepository']);
          openSync = open === null ? null : listOpenSyncPrs(open);
        }
        if (openSync === null) verdict = unknown();
        else if (openSync.length) verdict = { state: SYNC_PR_STATE.OPEN_UNRELATED, number: openSync[0], repo: slugOf() };
      }
      pairs.set(key, verdict);
      return verdict;
    },
  };
}

/**
 * A READ-ONLY `gh` with the same account fallback as `createGhWithAccountFallback`, but one that NEVER switches gh's active
 * account: a second signed-in account is tried with its token in that one child's environment only (`gh auth token --user` →
 * `GH_TOKEN`). Built for the sync's sync-PR oracle (lib/sync-divergence.mjs `createSyncPrOracle`), which runs inside
 * `sync-to-repos.mjs` where several consumers may sync concurrently; a global `gh auth switch` there could interleave with another
 * process and change which account it uses. Nothing global changes, so there is nothing to restore. The token never reaches argv.
 *
 * @param {{run: Runner, repoRoot: string}} input
 * @returns {(args: string[], opts?: {timeoutMs?: number}) => ReturnType<Runner>}
 */
export function createTokenFallbackGh({ run, repoRoot, now = Date.now }) {
  let accounts; // discovered once per target, only when a call first needs a fallback
  return (args, opts = {}) => {
    // One absolute deadline bounds the WHOLE fallback chain (status + a token + a retry per inactive account), not each child alone.
    const left = () => (Number.isFinite(opts.deadlineAt) ? opts.deadlineAt - now() : Infinity);
    const bound = () => {
      const ms = Math.min(opts.timeoutMs > 0 ? opts.timeoutMs : Infinity, left());
      return Number.isFinite(ms) ? { timeoutMs: Math.max(1, Math.floor(ms)) } : {};
    };
    const r = run('gh', args, { cwd: repoRoot, ...bound() });
    if (ok(r) || !isRepoNotResolvable(`${r.stderr}\n${r.stdout}`)) return r;
    if (accounts === undefined) {
      if (left() <= 0) return r;
      const status = run('gh', ['auth', 'status'], { cwd: repoRoot, ...bound() });
      // ONLY github.com accounts: every request is pinned to github.com, and another host's token must never be sent there.
      accounts = parseGhAccounts(`${status.stdout}\n${status.stderr}`).filter((a) => !a.active && String(a.host).toLowerCase() === GITHUB_HOST);
    }
    let last = r;
    for (const acct of accounts) {
      if (left() <= 0) return last;
      const tok = run('gh', ['auth', 'token', '--hostname', acct.host, '--user', acct.login], { cwd: repoRoot, ...bound() });
      const token = ok(tok) ? String(tok.stdout ?? '').trim() : '';
      if (!token || left() <= 0) continue;
      last = run('gh', args, { cwd: repoRoot, ...bound(), env: { GH_TOKEN: token } });
      if (ok(last)) return last;
    }
    return last;
  };
}

/**
 * The oracle for one sync target, as `sync-to-repos.mjs` builds it. "Fresh" (question c) = the base-lag check MEASURED the checkout
 * ON its base branch and current with origin (or fast-forwarded it), so anything merged on origin is already in HEAD.
 *
 * @param {string} repoPath
 * @param {{measured: boolean, onBase?: boolean, outcome: string}} baseLag — `enforceBaseLagForTarget`'s result
 * @param {{run?: Runner}} [opts] — test seam
 */
export function syncPrOracleForTarget(repoPath, baseLag, { run = spawnRunner } = {}) {
  return createSyncPrOracle({
    repoRoot: repoPath,
    gh: createTokenFallbackGh({ run, repoRoot: repoPath }),
    baseFresh: baseLag.measured === true && baseLag.onBase === true && (baseLag.outcome === 'current' || baseLag.outcome === 'fast-forwarded'),
  });
}

/**
 * Rule 2c asked GitHub between the sync reading a destination's bytes and writing it, so it re-reads them first: a destination that
 * moved meanwhile (a human or tool edited it) is refused, never overwritten on stale evidence. Only this rule widened the read→write
 * gap, so only it pays the re-read. Returns the refusal entry to record, or null when the write may proceed. IMPURE (one read).
 *
 * @param {{reason: string}} decision
 * @param {{dstRel: string, dstPath: string, dstHash: string|null, vcs: {staleSyncRef?: string|null}|null}} at
 * @returns {{path: string, reason: string, staleSyncRef: string|null, staleSyncPr: {state: string, number: null}}|null}
 */
export function recheckClosedPrAdoption(decision, { dstRel, dstPath, dstHash, vcs }) {
  if (decision.reason !== 'diverged-closed-sync-pr') return null;
  let now = null;
  try { now = crypto.createHash('sha256').update(fs.readFileSync(dstPath)).digest('hex'); } catch { now = null; }
  if (now === dstHash) return null;
  return { path: dstRel, reason: 'diverged-stale-checkout', staleSyncRef: vcs?.staleSyncRef ?? null,
    staleSyncPr: { state: SYNC_PR_STATE.UNKNOWN, number: null } };
}

/**
 * The receipt's `divergedOverwritten` entry for a loud write: rule 2c's also names the closed PR it relied on.
 * @param {string} dstRel @param {{reason: string}} decision @param {{staleSyncPr?: {number: number|null}|null}|null} vcs
 */
export function overwriteReceiptEntry(dstRel, decision, vcs) {
  const n = decision.reason === 'diverged-closed-sync-pr' ? vcs?.staleSyncPr?.number : null;
  return { path: dstRel, reason: decision.reason, ...(Number.isInteger(n) ? { syncPr: n } : {}) };
}
