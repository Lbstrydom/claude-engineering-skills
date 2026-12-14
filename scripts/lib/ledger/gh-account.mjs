/**
 * @fileoverview Which GitHub account reads a repo (docs/plans/own-model-pr-derived-work-items.md section 2.6).
 *
 * The sweep must not depend on whichever account `gh` has active: that account may be unable to see the repo (a personal
 * account against an org repo, or the reverse), and the sweep then reads an empty or refused answer. The account is resolved
 * PER REPO, then handed to every `gh` call as `GH_TOKEN` (which outranks the active account), obtained with `gh auth token -u`.
 *
 * Candidates, in order: a DECLARED mapping (`CES_GH_ACCOUNTS=owner=account,owner2=account2`), the repo owner's own login, then
 * every other account `gh` is logged in to, then an explicit token in the environment (`GH_TOKEN`/`GITHUB_TOKEN`, the only
 * credential on a clean CI runner). The first one that can read the repo wins; an env token is probed, never trusted. None -> `unavailable:gh-account`.
 * The token is returned to the caller's closure only: it is never part of a result, a log line or an error message.
 *
 * @module scripts/lib/ledger/gh-account
 */
import { execFileSync } from '../child-process.mjs';
import { splitRepo } from './pr-sweep.mjs';

/** The result when no account can see the repo. Never a pass: callers turn it into a non-zero exit. */
export const GH_ACCOUNT_UNAVAILABLE = 'unavailable:gh-account';

/** Parse `owner=account,owner2=account2` (case-insensitive owner). Malformed pairs are ignored, never guessed. */
export function parseAccountMap(text) {
  const map = new Map();
  for (const pair of String(text ?? '').split(',')) {
    const m = pair.trim().match(/^([A-Za-z0-9_.-]+)\s*=\s*([A-Za-z0-9_.-]+)$/);
    if (m) map.set(m[1].toLowerCase(), m[2]);
  }
  return map;
}

const CALL_TIMEOUT_MS = 30_000;
/** One gh call, its timeout capped by what is left of the overall budget; an exhausted budget throws before spawning. */
const makeRun = (exec, now, deadline) => (args, env) => {
  const left = deadline - now();
  if (left <= 0) throw new Error('gh account resolution deadline');
  return exec('gh', args, { encoding: 'utf8', timeout: Math.min(CALL_TIMEOUT_MS, left), env, stdio: ['ignore', 'pipe', 'pipe'] });
};

/** Accounts `gh` is logged in to on github.com, or [] when it cannot say (an old gh, or not installed). */
function loggedInAccounts(run, env) {
  try {
    const j = JSON.parse(run(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'], env));
    return (j?.hosts?.['github.com'] ?? []).map((a) => a?.login).filter(Boolean);
  } catch { return []; }
}

/**
 * Pick the account that can read `repoName`.
 * @param {{repoName: string, env?: object, exec?: Function}} a
 * @returns {{account: string, token: string} | {unavailable: string, tried: string[]}}
 */
export const RESOLVE_DEADLINE_MS = 120_000;
export function resolveGhAccount({ repoName, env = process.env, exec = execFileSync, now = Date.now }) {
  const run = makeRun(exec, now, now() + RESOLVE_DEADLINE_MS);   // one monotonic budget across every gh call
  const r = splitRepo(repoName);
  if (!r) return { unavailable: GH_ACCOUNT_UNAVAILABLE, tried: [], reason: 'repo is not owner/name' };
  // Never let an ambient token decide: every probe sets GH_TOKEN itself, from the account under test.
  const base = { ...env, GH_HOST: 'github.com' };   // one forge for discovery, probe and sweep alike
  delete base.GH_TOKEN; delete base.GITHUB_TOKEN; delete base.GH_ENTERPRISE_TOKEN; delete base.GITHUB_ENTERPRISE_TOKEN;
  const declared = parseAccountMap(env.CES_GH_ACCOUNTS).get(r.owner.toLowerCase());
  const candidates = [...new Set([declared, r.owner, ...loggedInAccounts(run, base)].filter(Boolean))];
  const tried = [];
  for (const account of candidates) {
    let token;
    try { token = String(run(['auth', 'token', '--hostname', 'github.com', '-u', account], base)).trim(); } catch { continue; }   // not logged in as that account
    if (!token) continue;
    tried.push(account);
    try {
      run(['api', `repos/${r.owner}/${r.name}/pulls?per_page=1`, '--jq', 'length'], { ...base, GH_TOKEN: token });
      return { account, token };
    } catch { /* this account cannot see the repo (404/403) or the call failed: next candidate */ }
  }
  // An explicit environment token (token-only runners have no stored account). It is verified against THIS repo before use.
  const envToken = [env.GH_TOKEN, env.GITHUB_TOKEN].map((t) => String(t ?? '').trim()).find(Boolean) ?? '';
  if (envToken) {
    tried.push('env-token');
    try { run(['api', `repos/${r.owner}/${r.name}/pulls?per_page=1`, '--jq', 'length'], { ...base, GH_TOKEN: envToken }); return { account: 'env-token', token: envToken }; } catch { /* cannot see the repo */ }
  }
  return { unavailable: GH_ACCOUNT_UNAVAILABLE, tried };
}
