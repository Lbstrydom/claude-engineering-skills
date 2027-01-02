#!/usr/bin/env node
/**
 * @fileoverview `ci-merge` — wait for CI on the exact pushed head of one or more PRs, report a verdict per check, and
 * (only with `--merge`) squash-merge safely. Logic: `lib/ci-merge.mjs`. Synced to consumers.
 *
 * Usage:
 *   node scripts/ci-merge.mjs --pr 123 --wait-only                 # report mode: wait for EVERY check, verdict per check, change nothing
 *   node scripts/ci-merge.mjs --pr 123 --merge                     # wait, then merge if safe (the caller's explicit merge decision)
 *   node scripts/ci-merge.mjs --pr 123,124 --merge                 # serial queue: one PR at a time, stops at the first that does not merge
 *   node scripts/ci-merge.mjs --pr current --wait-only             # the current branch's PR
 *   node scripts/ci-merge.mjs --train --pr "123@$h123,124@$h124"   # merge train: each $h is the FULL audited sha; serial, skip a red PR, under the lease
 *
 * Flags:
 *   --pr <n[@sha][,n[@sha]...]|current>  PR number(s); required. `n@sha` pins that PR to the commit you audited
 *   --train                     merge train (docs/plans/consumer-merge-train.md): implies --merge, needs a pin on EVERY PR, skips a PR
 *                               that is red, moved or unmergeable and continues, treats a head with ANY failed attempt as red,
 *                               updates a PR that is behind its base even when the base does not require it, and holds the machine
 *                               lease for the whole train. Never reads or touches a local branch
 *   --lease-wait <min>          --train only: how long to wait for the machine lease (default 30, 0 = refuse at once, at most 720)
 *   --repo <owner/name>         pass to gh (default: gh resolves it from the checkout; origin is never assumed)
 *   --gh-account <name>         run gh as that signed-in account (second-account repos); GH_TOKEN in the environment also works
 *   --wait-only                 report only; never update a branch or merge
 *   --merge                     the explicit merge decision; without it nothing is ever merged
 *   --allow-fail <a,b>          check NAMES whose failure is tolerated (repeatable). UNSTABLE is refused unless every failure is listed
 *   --expect <a,b>              check NAMES that must appear in the rollup before a verdict (guards the "check not registered yet" race)
 *   --fail-fast                 stop at the first disallowed failure instead of waiting for the other checks
 *   --follow-head               with --merge: follow a head somebody else pushed (default: refuse, the decision covered the old head)
 *   --deploy-wait <check-name>  after merging, wait for that check run on the merge commit
 *   --timeout-min <n>           per-PR wait budget (default 45); --poll-sec <n> (default 20); --deploy-timeout-min <n> (default 20)
 *   --head <sha>                the commit you pushed (one --pr only): refuse if the PR head is a different commit, so a verdict is never for another commit
 *   --settle-sec <n>            the set of check names must hold still this long once all are done (default 60), so a slower workflow that has not registered yet is not missed
 *   --blocked-grace-sec <n>     how long to poll BLOCKED/UNKNOWN once every check is done (default 90)
 *   --no-checks-grace-sec <n>   how long to wait for the first check to register (default 120)
 *
 * stdout is ONE JSON envelope: {ok, mode, results[], report}. `report` is the text to paste into a done report.
 * Progress goes to stderr. Exit codes: 0 green/merged, 1 a check failed or the merge was refused, 2 bad input,
 * 3 timed out (the envelope names what is still pending).
 *
 * @module scripts/ci-merge
 */
import { spawnSync } from './lib/child-process.mjs';
import { ArgvError, assertKnownFlags, emit, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { ghEnvFor } from './lib/fleet/gh-account.mjs';
import { DEFAULTS, exitCodeFor, parseNameList, renderReport, runQueue } from './lib/ci-merge.mjs';
import { isStripHookInstalled } from './lib/commit-msg-hook.mjs';
import { repoIdentity } from './lib/fleet/lease-cmd.mjs';
import { LeaseConfigError, machineDir } from './lib/fleet/lease.mjs';
import { LEASE_RUN_TOKEN_ENV, launcherWatch, runUnderLease } from './lib/fleet/lease-run.mjs';
import { hostGateFromEnv } from './lib/fleet/lease-host.mjs';
import { HostLoadConfigError } from './lib/host-load.mjs';

const VALUE_FLAGS = ['--pr', '--repo', '--gh-account', '--allow-fail', '--expect', '--deploy-wait', '--timeout-min', '--poll-sec',
  '--deploy-timeout-min', '--blocked-grace-sec', '--no-checks-grace-sec', '--gh-bin', '--head', '--settle-sec', '--lease-wait'];
const BOOL_FLAGS = ['--wait-only', '--merge', '--fail-fast', '--follow-head', '--train', '--selfcheck-relocation'];
/** The machine-lease request a train makes (docs/plans/consumer-merge-train.md decision 7): sync-pr's shape, as a train. */
export const TRAIN_LEASE = Object.freeze({ kind: 'gate', priority: 'high', holder: 'ci-merge-train', forMin: 30, defaultWaitMin: 30, maxWaitMin: 720 });
const KNOWN = [...VALUE_FLAGS, ...BOOL_FLAGS];

/** Parse argv (after node + script) into `{values: Map<flag, string[]>, bools: Set}`. */
export function parseArgv(argv) {
  const values = new Map(); const bools = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new ArgvError(`ci-merge: unexpected argument "${a}"`);
    const eq = a.indexOf('=');
    const name = eq === -1 ? a : a.slice(0, eq);
    if (BOOL_FLAGS.includes(name)) {
      if (eq !== -1) throw new ArgvError(`ci-merge: ${name} takes no value (got "${a}"); omit the flag to turn it off`);
      bools.add(name); continue;
    }
    const val = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (val === undefined || val.startsWith('--')) throw new ArgvError(`ci-merge: ${name} needs a value`);
    values.set(name, [...(values.get(name) ?? []), val]);
  }
  return { values, bools };
}

function num(values, flag, dflt, { unit = 1 } = {}) {
  const v = values.get(flag)?.at(-1);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ArgvError(`ci-merge: ${flag} must be a positive number, got "${v}"`);
  return n * unit;
}

/** Build run options from parsed argv; throws ArgvError on any contradiction. */
export function buildOptions({ values, bools }) {
  const raw = (values.get('--pr') ?? []).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
  if (!raw.length) throw new ArgvError('ci-merge: --pr <n[@sha][,n[@sha]...]|current> is required');
  const entries = raw.map((p) => {
    if (p === 'current') return { pr: p, head: null };
    // Canonical decimal only: `007` and `7` would otherwise be two entries naming one PR.
    const m = /^([1-9]\d*)(?:@([0-9a-f]{7,40}))?$/i.exec(p);
    if (!m) throw new ArgvError(`ci-merge: "${p}" is not a PR number (no leading zero), or a PR number @ a hex commit sha`);
    return { pr: m[1], head: m[2] ? m[2].toLowerCase() : null };
  });
  const prs = entries.map((e) => e.pr);
  if (new Set(prs).size !== prs.length) throw new ArgvError('ci-merge: a PR is named twice in --pr');
  if (prs.includes('current') && prs.length > 1) throw new ArgvError('ci-merge: "current" cannot be combined with other PRs');
  const head = values.get('--head')?.at(-1) ?? null;
  if (head && !/^[0-9a-f]{7,40}$/i.test(head)) throw new ArgvError(`ci-merge: --head must be a hex commit sha, got "${head}"`);
  if (head && prs.length !== 1) throw new ArgvError('ci-merge: --head names one commit, so it needs exactly one --pr');
  if (head && entries.some((e) => e.head)) throw new ArgvError('ci-merge: pin the PR with --head or with n@sha, not both');
  const train = bools.has('--train');
  if (train) {
    if (bools.has('--wait-only')) throw new ArgvError('ci-merge: --train merges; it cannot be combined with --wait-only');
    if (prs.includes('current')) throw new ArgvError('ci-merge: --train needs PR numbers, each pinned n@sha, not "current"');
    const unpinned = entries.filter((e) => !e.head).map((e) => e.pr);
    if (unpinned.length) throw new ArgvError(`ci-merge: --train merges only audited heads: pin every PR as n@sha (unpinned: ${unpinned.join(', ')})`);
    // A prefix can be ambiguous, and the pin is compared EXACTLY with GitHub's head: a train takes the full object id only.
    const short = entries.filter((e) => e.head.length !== 40).map((e) => `${e.pr}@${e.head}`);
    if (short.length) throw new ArgvError(`ci-merge: --train needs the FULL 40-character commit sha of each audited head (abbreviated: ${short.join(', ')})`);
    if (bools.has('--follow-head')) throw new ArgvError('ci-merge: --train never follows a head somebody else pushed; drop --follow-head');
    if (head) throw new ArgvError('ci-merge: --train pins each PR as n@sha; drop --head');
  } else if (values.has('--lease-wait')) throw new ArgvError('ci-merge: --lease-wait applies only with --train');
  const merge = bools.has('--merge') || train;
  if (merge && bools.has('--wait-only')) throw new ArgvError('ci-merge: --merge and --wait-only are mutually exclusive');
  if (!merge && !bools.has('--wait-only')) throw new ArgvError('ci-merge: say what you want — --wait-only (report), --merge (the explicit merge decision) or --train');
  if (bools.has('--wait-only') && (bools.has('--follow-head') || values.has('--deploy-wait'))) throw new ArgvError('ci-merge: --follow-head and --deploy-wait apply only with --merge');
  let leaseWaitMin = TRAIN_LEASE.defaultWaitMin;
  const lw = values.get('--lease-wait')?.at(-1);
  if (lw !== undefined) {
    if (!/^\d+$/.test(lw) || Number(lw) > TRAIN_LEASE.maxWaitMin) throw new ArgvError(`ci-merge: --lease-wait must be a whole number of minutes from 0 to ${TRAIN_LEASE.maxWaitMin}, got "${lw}"`);
    leaseWaitMin = Number(lw);
  }
  return {
    prs,
    // The queue: a pinned entry carries its own head; an unpinned one is the bare ref, exactly as before.
    queue: entries.map((e) => (e.head ? { pr: e.pr, head: e.head } : e.pr)),
    train,
    leaseWaitMin,
    repo: values.get('--repo')?.at(-1) ?? null,
    ghAccount: values.get('--gh-account')?.at(-1) ?? null,
    ghBin: values.get('--gh-bin')?.at(-1) ?? 'gh',
    opts: {
      merge,
      train,
      continueOnFail: train,
      allowFail: parseNameList(values.get('--allow-fail')),
      expect: parseNameList(values.get('--expect')),
      failFast: bools.has('--fail-fast'),
      followHead: bools.has('--follow-head'),
      deployWait: values.get('--deploy-wait')?.at(-1) ?? null,
      expectHead: head,
      settleMs: num(values, '--settle-sec', DEFAULTS.settleMs, { unit: 1000 }),
      timeoutMs: num(values, '--timeout-min', DEFAULTS.timeoutMs, { unit: 60_000 }),
      pollMs: num(values, '--poll-sec', DEFAULTS.pollMs, { unit: 1000 }),
      deployTimeoutMs: num(values, '--deploy-timeout-min', DEFAULTS.deployTimeoutMs, { unit: 60_000 }),
      blockedGraceMs: num(values, '--blocked-grace-sec', DEFAULTS.blockedGraceMs, { unit: 1000 }),
      noChecksGraceMs: num(values, '--no-checks-grace-sec', DEFAULTS.noChecksGraceMs, { unit: 1000 }),
    },
  };
}

/** The real `gh`: never prompts, never coloured, in the declared account's environment when one is given. */
export function makeGh({ ghBin, env }) {
  return (args) => {
    const r = spawnSync(ghBin, args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
  };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  if (argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  assertKnownFlags(['', '', ...argv], KNOWN, { cli: 'ci-merge' });
  const parsed = buildOptions(parseArgv(argv));
  const { env, error: accountError } = ghEnvFor(parsed.ghAccount ? { ghAccount: parsed.ghAccount } : null, deps.env ?? process.env, deps.spawn ? { spawn: deps.spawn } : {});
  if (accountError) throw new ArgvError(`ci-merge: --gh-account ${parsed.ghAccount}: ${accountError}`);
  const d = {
    gh: deps.gh ?? makeGh({ ghBin: parsed.ghBin, env }),
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: deps.now ?? Date.now,
    stripAiCoAuthors: deps.stripAiCoAuthors ?? (() => isStripHookInstalled(process.cwd())),
    log: deps.log ?? ((m) => process.stderr.write(`ci-merge: ${m}\n`)),
  };
  const job = () => runQueue(parsed.queue, { ...parsed.opts, repo: parsed.repo }, d);
  const mode = parsed.train ? 'train' : parsed.opts.merge ? 'merge' : 'wait-only';
  let lease = null;
  let results;
  if (parsed.train) {
    const held = await runTrainLeased({ lease: 'lease' in deps ? deps.lease : {}, env: deps.env ?? process.env, waitMin: parsed.leaseWaitMin, log: d.log }, job);
    lease = held.lease;
    if (!held.ran) {
      // Nothing was read or merged. Not granted is "not yet" (3); a lease that could not be used is an error (1).
      const code = lease.outcome === 'not-granted' ? 3 : 1;
      const why = lease.code === 'host-busy' ? 'not granted: the machine is busy (host-busy); retry when it has capacity'
        : lease.outcome === 'not-granted' ? 'not granted' : 'unusable';
      const report = `ci-merge train: did not start: the machine lease was ${why} (${lease.reason ?? lease.code ?? lease.outcome}); nothing was read or merged`;
      d.log(report);
      process.exitCode = code;
      (deps.emit ?? emit)({ ok: false, mode, exitCode: code, lease, results: [], report });
      return code;
    }
    results = held.result;
  } else {
    results = await job();
  }
  const code = exitCodeFor(results);
  const report = renderReport(results);
  d.log(`\n${report}`);
  // 3 (timeout) must survive emit's `exitCode ||= 1`, so it is set first.
  if (code) process.exitCode = code;
  (deps.emit ?? emit)({ ok: code === 0, mode, exitCode: code, ...(lease ? { lease } : {}), results, report });
  return code;
}

/**
 * Run the train under the machine lease (plan decision 7), the way `sync-pr.mjs` runs a consumer: kind gate, priority high, one
 * holder per repo, the turn yielded on release. A train started under `fleet lease run` runs inside that lease (inherited token).
 * `lease === null` is the test seam that disables it; `lease.runUnderLease` / `lease.dir` / `lease.identity` / `lease.hostGate` replace
 * the real ones. The host gate (fleet-lease-host-load-aware) is read from THIS run's environment: a bad `FLEET_HOST_*` variable is the
 * caller's argument error (exit 2), raised before anything is read, acquired or merged.
 * @returns {Promise<{ran: boolean, result?: any, lease: {outcome: string, code?: string, reason?: string, waitedMs?: number, nested?: boolean}}>}
 */
export async function runTrainLeased({ lease, env, waitMin, log }, job) {
  if (lease === null) return { ran: true, result: await job(), lease: { outcome: 'disabled' } };
  let hostGate;
  if (Object.hasOwn(lease, 'hostGate')) hostGate = lease.hostGate;
  else {
    try { hostGate = hostGateFromEnv(env); } catch (e) {
      if (e instanceof HostLoadConfigError) throw new ArgvError(`ci-merge: ${e.message}`);
      throw e;
    }
  }
  let dir;
  try { dir = lease.dir ?? machineDir(env); } catch (e) {
    if (e instanceof LeaseConfigError) return { ran: false, lease: { outcome: 'lease-error', reason: e.message } };
    throw e;
  }
  const id = lease.identity ?? repoIdentity(process.cwd());
  if (!id) return { ran: false, lease: { outcome: 'lease-error', reason: 'could not identify this repository for the machine lease (run from inside its checkout)' } };
  const res = await (lease.runUnderLease ?? runUnderLease)({
    dir, identity: { repoKey: id.repoKey, holder: TRAIN_LEASE.holder }, repo: id.repo, kind: TRAIN_LEASE.kind, priority: TRAIN_LEASE.priority,
    forMin: TRAIN_LEASE.forMin, waitMin, endTurn: true, inheritedToken: env[LEASE_RUN_TOKEN_ENV] || undefined, hostGate,
    launcher: waitMin > 0 ? launcherWatch({ log }) : null, cmdName: 'node scripts/fleet.mjs', log: (m) => log(`lease: ${m}`),
  }, () => job());
  // `code` says WHY a grant was refused; `host-busy` is the machine being saturated, retryable, never a failure of the train.
  const summary = { outcome: res.ran ? 'ran' : (res.outcome ?? 'not-granted'), ...(!res.ran && res.code ? { code: res.code } : {}), ...(res.reason ? { reason: res.reason } : {}), ...(res.waitedMs !== undefined ? { waitedMs: res.waitedMs } : {}), ...(res.nested ? { nested: true } : {}) };
  return res.ran ? { ran: true, result: res.result, lease: summary } : { ran: false, lease: summary };
}

if (isInvokedAsScript(import.meta.url)) {
  let code;
  try {
    code = await main();
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    code = err instanceof ArgvError || err?.code === 'ARGV_ERROR' ? 2 : 1;
  }
  await finishAndExit(code);
}
