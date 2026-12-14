/**
 * @fileoverview `ledger` — the only writer verbs of the own-model decision ledger
 * (docs/plans/own-model-decision-ledger.md decision 14). Default-deny, secret-
 * redacted, repo-shaped: every event goes through `submitLedgerEvent`, never an
 * ad-hoc insert.
 *
 *   mint                              print a UUIDv7 work_item_id + the branch / PR-footer conventions
 *   record  --kind K [defaults]       event JSON on STDIN (never argv)
 *   task | outcome | usage            `record --kind <verb>`
 *   handover                          `record --kind decision` with snapshot:true
 *   correction --decision ID --proposal-file F --revision-file F --class C [--source S]
 *   flush                             drain the local spool into the store (idempotent)
 *   purge --work-item ID | --repo NAME   delete rows, barrier, and local copies
 *   sweep-reverts [--limit N]         close observation windows of merged outcomes
 *   sweep-prs [--dry-run]             derive task/outcome rows from this repo's PRs (last 30 d) and link audit runs to them
 *   rollup [--limit N]                per-work-item cost (own_model_task_cost)
 *   status                            spool backlog, quarantine, hook errors, ledger counts
 *
 * @module scripts/lib/cross-skill/commands/ledger
 */
import { execFileSync } from '../../child-process.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { CommandError } from '../dispatch.mjs';
import { mintWorkItemId, isWorkItemId, workItemFromBranch } from '../../ledger/work-item.mjs';
import { submitLedgerEvent } from '../../ledger/submit.mjs';
import {
  ledgerDir, ledgerEnabled, flushSpool, purgeLocal, spoolStatus, writeState, readState,
} from '../../ledger/spool.mjs';

const VERBS = new Set(['mint', 'record', 'task', 'outcome', 'usage', 'handover', 'correction', 'flush', 'purge', 'sweep-reverts', 'sweep-prs', 'rollup', 'status']);
const ALIAS_KIND = { task: 'task', outcome: 'outcome', usage: 'usage', handover: 'decision' };
const USAGE = 'usage: ledger mint | record --kind K (event JSON on stdin) | task|outcome|usage|handover | correction --decision ID --proposal-file F --revision-file F --class C | flush | purge --work-item ID|--repo NAME | sweep-reverts | sweep-prs [--dry-run] | rollup | status';

function parseLimit(raw, dflt) {
  if (raw == null) return dflt;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 1000) throw new CommandError('BAD_INPUT', `--limit must be an integer 1-1000 (got ${raw})`);
  return Number(raw);
}

/** Work item: explicit flag, then env, then the wi- segment of the current branch; never guessed. */
function resolveWorkItem(flagValue, env = process.env) {
  const given = flagValue ?? env.OWN_MODEL_WORK_ITEM_ID ?? null;
  if (given != null) {
    if (!isWorkItemId(given)) throw new CommandError('BAD_INPUT', `work item must be a UUIDv7 (got ${given})`);
    return given;
  }
  try {
    const b = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return workItemFromBranch(b);
  } catch { return null; }
}

function envelopeDefaults(ctx, kind) {
  return {
    kind,
    work_item_id: resolveWorkItem(ctx.flag('work-item')),
    coordinator: ctx.flag('coordinator') ?? 'other',
    actor: ctx.flag('actor') ?? 'coordinator',
    event_at: new Date().toISOString(),
  };
}

function receiptToEnvelope(res) {
  // `failed-retryable` (spool full) means the event was NOT kept anywhere: a failure, not a deferral.
  const refused = res.state === 'refused' || res.state === 'failed-permanent' || res.state === 'failed-retryable';
  if (refused) throw new CommandError('WRITE_FAILED', `ledger event ${res.state}: ${res.reason ?? res.error ?? 'unknown'}`, { receipt: res }, 1);
  return { ok: true, cloud: res.state === 'persisted' || res.state === 'duplicate', receipt: res };
}

export async function ledgerCmd(ctx) {
  const verb = ctx.verb;
  if (!VERBS.has(verb)) throw new CommandError('BAD_INPUT', USAGE);

  if (verb === 'mint') {
    const id = mintWorkItemId();
    return { ok: true, cloud: false, work_item_id: id, branch_segment: `wi-${id}`, pr_footer: `Work-Item: ${id}`, trailer: `AI-Work-Item: ${id}` };
  }

  if (verb === 'record' || ALIAS_KIND[verb]) {
    const kind = verb === 'record' ? ctx.flag('kind') : ALIAS_KIND[verb];
    if (!kind) throw new CommandError('BAD_INPUT', 'record needs --kind task|decision|correction|outcome|usage');
    const body = ctx.payload();
    const payload = verb === 'handover' ? { ...(body.payload ?? body), snapshot: true } : (body.payload ?? body);
    const envelope = { ...envelopeDefaults(ctx, kind), ...(body.payload ? body : {}), payload };
    return receiptToEnvelope(await submitLedgerEvent(envelope, { cwd: process.cwd() }));
  }

  if (verb === 'correction') {
    const read = (flag) => {
      const f = ctx.flag(flag);
      if (!f) throw new CommandError('BAD_INPUT', `correction needs --${flag} <file>`);
      const p = path.resolve(f);
      try { return fs.readFileSync(p, 'utf8').trim(); } catch (err) { throw new CommandError('BAD_INPUT', `cannot read --${flag} ${f}: ${err.code ?? err.message}`); }
    };
    const decision = ctx.flag('decision');
    if (!decision) throw new CommandError('BAD_INPUT', 'correction needs --decision <decision_id> (the decision being corrected)');
    const payload = { class: ctx.flag('class'), source: ctx.flag('source') ?? 'chat', proposal_text: read('proposal-file'), revision_text: read('revision-file') };
    const envelope = { ...envelopeDefaults(ctx, 'correction'), actor: ctx.flag('actor') ?? 'louis', decision_id: decision, payload };
    return receiptToEnvelope(await submitLedgerEvent(envelope, { cwd: process.cwd() }));
  }

  // ── store-backed verbs ────────────────────────────────────────────────────
  // The registry entry is cloud:'none' (mint/record must work with no store), so the dispatcher does NOT
  // initialise the store and `ctx.cloud.enabled` is always false here. Ask the port directly: its
  // isCloudEnabled() builds the pool lazily. (A first cut read ctx.cloud.enabled and every store verb
  // silently degraded: found when `ledger status` printed cloud:false against a reachable store.)
  const cloudOn = await ctx.deps.isCloudEnabled();
  if (verb === 'status') {
    const dir = ledgerDir();
    const local = spoolStatus(dir);
    let store = null;
    if (cloudOn) {
      const m = ctx.deps;
      try { store = { counts: await m.readLedgerCounts(), generation: await m.readPurgeGeneration() }; } catch (err) { store = { error: err.message }; }
    }
    const empty = local.spooled == null && (!store || !store.counts || store.counts.length === 0);
    return { ok: true, cloud: cloudOn, enabled: ledgerEnabled(), measured: !empty, local, store,
      ...(empty ? { note: 'UNMEASURED: nothing captured yet, which is not the same as zero events' } : {}) };
  }

  if (verb === 'sweep-prs') return sweepPrsVerb(ctx, cloudOn);

  if (!cloudOn) return { ...ctx.degrade(), verb };
  const m = ctx.deps;

  if (verb === 'flush') {
    if (!ledgerEnabled()) return { ok: true, cloud: true, disabled: true };
    // Refresh the local eligibility cache for THIS repo (and the purge generation), so the
    // spool-only hooks keep content for a repo the store just confirmed.
    try {
      const { resolveRepoIdentity } = await import('../../repo-identity.mjs');
      const looked = await m.lookupRepoFlag(resolveRepoIdentity(process.cwd()).name);
      writeState(ledgerDir(), { generation: await m.readPurgeGeneration(), ...(looked.flag !== 'unknown' ? { repo: looked } : {}) });
    } catch { /* the cache stays as it was */ }
    const res = await flushSpool({ dir: ledgerDir(), write: m.recordLedgerEvents });
    if (res.error) throw new CommandError('WRITE_FAILED', `ledger not flushed: ${res.error}; ${res.remaining} event(s) stay spooled`, { ...res }, 1);
    return { ok: true, cloud: true, ...res };
  }

  if (verb === 'purge') {
    const workItem = ctx.flag('work-item') ?? null;
    const repo = ctx.flag('repo') ?? null;
    if (!workItem && !repo) throw new CommandError('BAD_INPUT', 'purge needs --work-item <id> or --repo <name>');
    if (workItem && !isWorkItemId(workItem)) throw new CommandError('BAD_INPUT', `--work-item must be a UUIDv7 (got ${workItem})`);
    const dir = ledgerDir();
    // Barrier + delete in ONE database transaction first; local copies after, so a
    // replay of a copy that survives is refused by its older generation.
    const res = await m.purgeLedger({ workItem, repo });
    writeState(dir, { generation: res.generation });
    const local = purgeLocal(dir, { workItem, repo });
    return { ok: true, cloud: true, ...res, localRemoved: local, generation: readState(dir).generation };
  }

  if (verb === 'rollup') return { ok: true, cloud: true, rows: await m.readTaskCost({ limit: parseLimit(ctx.flag('limit'), 50) }) };

  // sweep-reverts
  const { sweepReverts } = await import('../../ledger/sweep.mjs');
  const { resolveRepoIdentity } = await import('../../repo-identity.mjs');
  const dir = ledgerDir();
  // Resume where the last page ended (persisted in the local state file); a page that was not full clears it, so unobservable
  // candidates are revisited from the start next time instead of being starved behind a stale cursor.
  const res = await sweepReverts({
    cwd: process.cwd(), limit: parseLimit(ctx.flag('limit'), 200), after: readState(dir).sweepCursor ?? null,
    repoName: resolveRepoIdentity(process.cwd()).name,
    deps: { listCandidates: m.listMergedAwaitingObservation, submit: (e, o) => submitLedgerEvent(e, { cwd: process.cwd(), ...o }) },
  });
  if (res.status === 'ok') writeState(dir, { sweepCursor: res.next });
  return { ok: true, cloud: true, ...res };
}

/**
 * `ledger sweep-prs`: this repo's PRs of the last 30 days become task/outcome rows, and unlinked audit runs get their PR's work item
 * (docs/plans/own-model-pr-derived-work-items.md). `--dry-run` reads GitHub and prints the plan; it writes nothing and needs no store.
 */
async function sweepPrsVerb(ctx, cloudOn) {
  const dryRun = ctx.hasFlag('dry-run');
  if (!dryRun && !cloudOn) return { ...ctx.degrade(), verb: 'sweep-prs' };
  if (!ledgerEnabled()) return { ok: true, cloud: cloudOn, disabled: true };
  const { sweepPrs, defaultGraphql, GhUnavailableError } = await import('../../ledger/pr-sweep.mjs');
  const { resolveRepoIdentity } = await import('../../repo-identity.mjs');
  const m = ctx.deps;
  const repoName = resolveRepoIdentity(process.cwd()).name;
  if (!repoName) throw new CommandError('BAD_INPUT', 'cannot resolve the canonical name of this repository');
  // One eligibility and generation lookup for the whole sweep (not one per event): the events pass `purgeGeneration: 0` anyway.
  let flag = null;
  const memo = {
    resolveRepoName: () => repoName,
    isCloudEnabled: async () => cloudOn,
    lookupRepoFlag: async (name) => (flag ??= await m.lookupRepoFlag(name)),
    readPurgeGeneration: async () => 0,
    recordLedgerEvents: m.recordLedgerEvents,
    ledgerDir,
  };
  // The account is resolved for THIS repo and passed to every gh call; the active account is never relied on.
  const { resolveGhAccount } = await import('../../ledger/gh-account.mjs');
  const acct = (m.resolveGhAccount ?? resolveGhAccount)({ repoName });
  if (acct.unavailable) return { ok: false, cloud: cloudOn, verb: 'sweep-prs', repo: repoName, status: acct.unavailable, unavailable: true, accounts_tried: acct.tried ?? [] };
  try {
    const res = await sweepPrs({
      repoName, dryRun, deps: { graphql: defaultGraphql({ cwd: process.cwd(), token: acct.token }), existingEvents: cloudOn ? m.listPrEvents : null,
        readLinkableRuns: cloudOn ? m.readLinkableRuns : null, linkAuditRuns: cloudOn ? m.linkAuditRuns : null, submit: (e, o) => submitLedgerEvent(e, { cwd: process.cwd(), deps: memo, ...o }) },
    });
    const { prList, plan, ...envelope } = res;
    // unavailable linkage (a failed read, a store that would not take the writes) is a FAILED sweep, not a quiet success
    return { ok: envelope.status === 'ok', cloud: cloudOn, repo: repoName, gh_account: acct.account, ...envelope,
      ...(dryRun ? { plan: dryRunPlan(prList, plan) } : {}) };
  } catch (err) {
    if (err instanceof GhUnavailableError) // unavailable is never a pass: `ok:false` makes the exit code non-zero, so a maintenance run cannot read a missing `gh` as a clean sweep
    return { ok: false, cloud: cloudOn, verb: 'sweep-prs', status: `unavailable:${err.message}`, unavailable: true };
    throw err;
  }
}

/** One pass over the planned events: a per-PR count, never a filter per PR. */
function dryRunPlan(prList, plan) {
  const counts = new Map();
  for (const e of plan.events) { const ref = e.payload.brief_ref ?? e.payload.ref; counts.set(ref, (counts.get(ref) ?? 0) + 1); }
  return prList.map((p) => ({ pr: p.number, state: p.state, work_item: plan.bindings.get(p.number).explicit ? 'explicit' : 'derived', events: counts.get(`pr:${p.number}`) ?? 0 }));
}
