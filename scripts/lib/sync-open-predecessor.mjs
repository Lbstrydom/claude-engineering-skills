/**
 * @fileoverview "Is an earlier sync PR still unmerged?" - the up-front stop for the stale-manifest ratchet (upstream 137f312d,
 * storyline's event fff42de3, 2026-12-06).
 *
 * A sync writes its hashes into the consumer's GITIGNORED `scripts/.sync-manifest.json` and `sync:pr` commits the files onto a
 * `chore/sync-<sha>` branch; the consumer's checkout goes back to main, whose files are the OLD bytes. Until that PR MERGES,
 * the manifest and the disk disagree for every path the sync updated, so the NEXT sync reads `disk != base` and refuses those
 * paths as `diverged-stale-checkout`. It is not the close that strands them: a sync that runs while the predecessor's PR is
 * still OPEN does it (storyline: 9, then 2, then 11 refusals across three unmerged branches; #667's sync ran 21 minutes before
 * #666 closed). So a sync into a consumer that has an unmerged sync PR open is refused up front, naming the PR: a loud stop
 * instead of a silent, permanent strand. `--allow-open-sync-pr` is the deliberate override (the PR is abandoned; follow with
 * `sync-repin.mjs`).
 *
 * Fail CLOSED (#604's rule: every unanswered question keeps the refusal): if GitHub cannot be asked (gh down, no auth, rate limit,
 * an unreadable or full page with no sync PR in it), the answer is `unknown` and the target is REFUSED with the reason - the same
 * failure that stranded 11 storyline files. `--allow-open-sync-pr` overrides both cases. A consumer whose `origin` is not a
 * github.com remote cannot have a sync PR (`sync:pr` opens them through gh), so there is nothing to ask: `none`, not `unknown`.
 *
 * @module scripts/lib/sync-open-predecessor
 */
import { SYNC_BRANCH_PREFIX } from './sync-divergence.mjs';
import { resolveOriginSlug, createTokenFallbackGh, GITHUB_HOST, SYNC_PR_OPEN_LIST_LIMIT, SYNC_PR_GH_TIMEOUT_MS } from './sync-pr-state.mjs';
import { spawnRunner } from './sync-base-lag.mjs';

/**
 * Open, same-repository sync PRs from `gh pr list --json number,headRefName,url,isCrossRepository`. PURE.
 * @param {string} text
 * @returns {{number: number, branch: string, url: string}[]|null} null when unparseable or a full page (completeness unprovable)
 */
export function parseOpenSyncPrs(text, { limit = SYNC_PR_OPEN_LIST_LIMIT } = {}) {
  let rows;
  try { rows = JSON.parse(String(text ?? '')); } catch { return null; }
  if (!Array.isArray(rows)) return null;
  if (!rows.every((r) => r && Number.isInteger(r.number) && typeof r.headRefName === 'string' && typeof r.isCrossRepository === 'boolean')) return null;
  const prs = rows.filter((r) => !r.isCrossRepository && r.headRefName.startsWith(SYNC_BRANCH_PREFIX))
    .map((r) => ({ number: r.number, branch: r.headRefName, url: typeof r.url === 'string' ? r.url : '' })).sort((a, b) => a.number - b.number);
  // A FULL page proves presence but not absence: an open sync PR found in it is real evidence; "none" is not claimable (audit M7).
  return rows.length >= limit && prs.length === 0 ? null : prs;
}

/**
 * Ask GitHub. IMPURE; never throws.
 * @returns {{state: 'none'|'open'|'unknown', prs: Array<{number: number, branch: string, url: string}>, repo: string|null, reason?: string}}
 */
export function askOpenSyncPrs(repoPath, { run = spawnRunner, repoSlug } = {}) {
  const repo = repoSlug === undefined ? resolveOriginSlug(repoPath) : repoSlug;
  if (!repo) return { state: 'none', prs: [], repo: null, reason: 'origin is not a github.com remote: no sync PR can exist' };
  let r;
  try {
    r = createTokenFallbackGh({ run, repoRoot: repoPath })(['pr', 'list', '--repo', `${GITHUB_HOST}/${repo}`, '--state', 'open', '--limit', String(SYNC_PR_OPEN_LIST_LIMIT),
      '--json', 'number,headRefName,url,isCrossRepository'], { timeoutMs: SYNC_PR_GH_TIMEOUT_MS });
  } catch (e) { return { state: 'unknown', prs: [], repo, reason: e.message }; }
  if (!r || r.error || r.status !== 0) return { state: 'unknown', prs: [], repo, reason: 'gh could not list open PRs' };
  const prs = parseOpenSyncPrs(r.stdout);
  if (prs === null) return { state: 'unknown', prs: [], repo, reason: 'gh returned an unreadable or full page of PRs' };
  return { state: prs.length ? 'open' : 'none', prs, repo };
}

/**
 * The decision and its lines for one target. PURE given the answer.
 * @returns {{stop: boolean, lines: string[]}}
 */
export function describeOpenPredecessor(answer, { name, allow = false, dryRun = false, colors = {} }) {
  const { R = '', Y = '', D = '', X = '' } = colors;
  if (answer.state === 'unknown') {
    if (allow) return { stop: false, lines: [`  ${Y}note${X}  ${name}: --allow-open-sync-pr - could not check for an unmerged sync PR (${answer.reason}); proceeding unverified`] };
    return { stop: true, lines: [
      `  ${dryRun ? `${Y}WOULD SKIP` : `${R}SKIP`}${X}  ${name}: could not check whether an earlier sync PR is still unmerged (${answer.reason})`,
      `  ${D}An unanswered question keeps the refusal: syncing past an open sync PR strands its paths in the manifest. Fix gh access (gh auth status) and re-run,`,
      `  or re-run with --allow-open-sync-pr to proceed unverified.${X}`,
    ] };
  }
  if (answer.state !== 'open') return { stop: false, lines: [] };
  const list = answer.prs.map((p) => `#${p.number} (${p.branch})${p.url ? ` ${p.url}` : ''}`).join(', ');
  if (allow) return { stop: false, lines: [`  ${Y}note${X}  ${name}: --allow-open-sync-pr - writing while ${list} is unmerged; its paths WILL be refused next sync until it merges (or sync-repin.mjs)`] };
  return { stop: true, lines: [
    `  ${dryRun ? `${Y}WOULD SKIP` : `${R}SKIP`}${X}  ${name}: an earlier sync PR is still unmerged: ${list}`,
    `  ${D}Syncing again now would write new hashes into the gitignored manifest while the files on main are still the old bytes: every path that PR updated`,
    `  would then be refused as a stale checkout, permanently. Merge ${answer.prs.length === 1 ? 'it' : 'them'} first and run \`git pull --ff-only\` in the consumer, then re-run. If the PR is abandoned, close it`,
    `  and re-run with --allow-open-sync-pr, then fix any stranded entries with sync-repin.mjs.${X}`,
  ] };
}

/** One call for the sync loop: ask, decide. */
export function guardOpenSyncPr(repo, { dryRun, allow, colors, run } = {}) {
  return describeOpenPredecessor(askOpenSyncPrs(repo.path, { run }), { name: repo.name, allow, dryRun, colors });
}
