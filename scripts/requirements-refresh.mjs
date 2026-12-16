#!/usr/bin/env node
import './lib/help-guard-run.mjs';
/**
 * @fileoverview Refresh the requirements ledger: read again the files whose rules were read from older content, and open ONE
 * pull request with the new ledger and map. Plan: docs/plans/rules-in-audits.md section 2.4 (this repo only, not synced).
 *
 *   node scripts/requirements-refresh.mjs --max-usd 5     # refresh and open a PR
 *   node scripts/requirements-refresh.mjs --dry-run       # list the files and the expected cost
 *
 * The invoking checkout is never read for its ledger and never written: a throwaway worktree is cut from the freshly fetched
 * `origin/main`, the code runs from here and works on that worktree, and the PR is never merged here. One spend limit covers
 * every model call (`lib/requirements/spend-guard.mjs`): before each call it reserves an upper bound (input at one token per byte,
 * output at the full cap), so --max-usd is not passed unless a price changes mid-run. The reported spend is that bound corrected
 * by each call's real cost. Exit codes: 0 done, or nothing to do, or a limit reached · 1 a failure,
 * a refusal (open PR, lock held) or nothing finished · 2 usage.
 *
 * @module scripts/requirements-refresh
 */
import './lib/load-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { assertRepoRoot } from './lib/assert-repo-root.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { withFileLock, LockTimeoutError } from './lib/file-lock.mjs';
import { resolveMainRoot } from './lib/pinned-worktree/paths.mjs';
import { resolveModel } from './lib/model-resolver.mjs';
import { spawnRunner, ok, why } from './lib/sync-base-lag.mjs';
import {
  BASE_BRANCH, LANDING_BASE_REF, NET_TIMEOUT_MS, commitOnly, fetchBase, gitWith, openPr, parsePrUrl, pushBranch, startBranchWorktree,
} from './lib/pr-landing.mjs';
import { defaultModelCall, extractRequirements } from './lib/requirements/extract.mjs';
import { contentHash } from './lib/requirements/freshness.mjs';
import { classifyGapsBatched } from './lib/requirements/gap-challenge.mjs';
import { LEDGER_PATH, dropGoneFiles, loadLedger, writeLedger } from './lib/requirements/ledger.mjs';
import { PAIRING_SENTINEL, PAIRING_SYSTEM_PROMPT, makePairingCall } from './lib/requirements/pairing.mjs';
import { withBudget } from './lib/requirements/spend-guard.mjs';
import { cmdExtract, cmdReconcile, renderMap } from './requirements.mjs';

const MAP_PATH = 'docs/requirements-map.md';
const OVERRIDES_PATH = '.requirements/overrides.json';
const BRANCH_PREFIX = 'chore/requirements-refresh-';
const WORKTREE_PREFIX = 'requirements-refresh-';
const KEPT_MARKER = '.kept-for-recovery';
const DEFAULT_BATCH = 8;
const DEFAULT_MAX_MINUTES = 40;
/** Expected cost of reading one file again (3.2 cents; measured on the 2026-12-14 trial, see the plan section 6). */
const EXPECTED_USD_PER_FILE = 0.032;
const KNOWN_FLAGS = ['--max-usd', '--max-minutes', '--dry-run', '--help'];

const HELP = `requirements-refresh — read again the files whose rules are out of date, and open one PR

  node scripts/requirements-refresh.mjs --max-usd 5 [--max-minutes ${DEFAULT_MAX_MINUTES}]
  node scripts/requirements-refresh.mjs --dry-run
`;

/**
 * @param {string[]} argv arguments after the script name
 * @returns {{maxUsd?: number, maxMinutes: number, dryRun: boolean, help: boolean, error?: string}}
 */
export function parseRefreshArgs(argv) {
  const value = (name) => { const i = argv.indexOf(name); return i === -1 ? null : (argv[i + 1] ?? ''); };
  const out = { maxMinutes: DEFAULT_MAX_MINUTES, dryRun: argv.includes('--dry-run'), help: argv.includes('--help') };
  const usd = value('--max-usd');
  if (usd !== null) {
    const n = Number(usd);
    if (!(n > 0) || !Number.isFinite(n)) return { ...out, error: '--max-usd needs a positive number (US dollars)' };
    out.maxUsd = n;
  }
  const minutes = value('--max-minutes');
  if (minutes !== null) {
    const n = Number(minutes);
    if (!(n > 0) || !Number.isFinite(n)) return { ...out, error: '--max-minutes needs a positive number' };
    out.maxMinutes = n;
  }
  if (!out.dryRun && !out.help && out.maxUsd === undefined) return { ...out, error: '--max-usd <dollars> is required (or --dry-run)' };
  return out;
}

const defaultStamp = () => `${new Date().toISOString().replace(/\D/g, '').slice(0, 17)}-${process.pid}`;
const defaultRender = (wt) => { atomicWriteFileSync(path.join(wt, MAP_PATH), renderMap(wt).text); };

/** The real provider calls. `pair` is built per run, from the model it will be priced at. */
function defaultProviders(pairModel) {
  return { extract: defaultModelCall, gap: defaultModelCall, pair: makePairingCall({ model: pairModel }) };
}

/** Files of `files` ordered by the time they last changed on `HEAD` of `wt`, newest first (name order for ties and unknowns). */
function orderByRecency(run, wt, files) {
  const latest = new Map();
  for (let i = 0; i < files.length; i += 80) {
    const r = run('git', ['--literal-pathspecs', 'log', '--format=@%ct', '--name-only', 'HEAD', '--', ...files.slice(i, i + 80)], { cwd: wt, timeoutMs: NET_TIMEOUT_MS });
    if (!ok(r)) return { files: [...files].sort(), note: `git log failed (${why(r)}): files are in name order` };
    let ts = 0;
    for (const line of r.stdout.split('\n')) {
      if (line.startsWith('@')) ts = Number(line.slice(1)) || 0;
      else if (line.trim() && !latest.has(line.trim())) latest.set(line.trim(), ts);
    }
  }
  return { files: [...files].sort((a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0) || (a < b ? -1 : 1)), note: null };
}

/**
 * Group the stale files into batches that never split a rule across batches. A rule that names more than one file is replaced or
 * dropped when ANY of its files is read again (`reconcile` keeps a prior rule only when none of its files is in the run), so its
 * other files must be read in the SAME run, else their share of the rule is lost while their hash still says "current".
 * Files joined by a shared rule form one unit; units keep the recency order of their newest stale member and are packed in
 * order; a unit larger than `size` goes in a batch of its own. Pure.
 *
 * @param {{stale: string[], ledger: object, size: number}} a `stale` is already in recency order
 * @returns {{batches: string[][], companions: string[], unitOf: Map<string, string[]>}} `companions` are the files added only because a
 *   chain of shared rules joins them to a stale file; `unitOf` gives every file of the unit a file belongs to
 */
export function groupBatches({ stale, ledger, size }) {
  const covered = new Set(ledger.coveredFiles);
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  const join = (a, b) => { add(a); add(b); parent.set(find(a), find(b)); };
  const staleSet = new Set(stale);
  for (const f of stale) add(f);
  for (const r of ledger.requirements) {
    const files = [...new Set((r.provenance || []).map((p) => p.file))].filter((f) => covered.has(f));
    if (files.length > 1) for (const f of files.slice(1)) join(files[0], f);   // every link, so A-B and B-C make one unit with A
  }
  const units = new Map();
  for (const f of stale) { const k = find(f); if (!units.has(k)) units.set(k, []); }
  for (const f of parent.keys()) { const k = find(f); if (units.has(k)) units.get(k).push(f); }
  const unitOf = new Map();
  for (const u of units.values()) for (const f of u) unitOf.set(f, [...new Set(u)]);
  const order = [...units.values()].map((u) => ({ files: [...new Set(u)], first: Math.min(...u.filter((f) => staleSet.has(f)).map((f) => stale.indexOf(f))) }))
    .sort((a, b) => a.first - b.first);
  const batches = []; let cur = [];
  for (const { files } of order) {
    const sorted = [...files].sort((a, b) => (staleSet.has(a) ? stale.indexOf(a) : 1e9) - (staleSet.has(b) ? stale.indexOf(b) : 1e9) || (a < b ? -1 : 1));
    if (cur.length && cur.length + sorted.length > size) { batches.push(cur); cur = []; }
    cur.push(...sorted);
    if (cur.length >= size) { batches.push(cur); cur = []; }
  }
  if (cur.length) batches.push(cur);
  return { batches, companions: [...new Set([...unitOf.keys()])].filter((f) => !staleSet.has(f)), unitOf };
}

/** Remove throwaway worktrees (and their branches) that an earlier, killed run left behind. */
function removeLeftovers({ run, repoRoot, log }) {
  const git = gitWith(run);
  const listed = git(['worktree', 'list', '--porcelain'], repoRoot);
  if (!ok(listed)) return;
  for (const block of listed.stdout.split(/\r?\n\r?\n/)) {
    const wtPath = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (!wtPath || !new RegExp(`${WORKTREE_PREFIX}[^/\\\\]*[/\\\\]wt$`).test(wtPath)) continue;
    // A worktree kept after a failure holds the only copy of paid work: never swept.
    // The marker is the loud signal; the state of the worktree is the one that cannot fail to be written: a commit beyond the
    // base, or any uncommitted change, is work somebody paid for.
    const ahead = git(['rev-list', '--count', `${LANDING_BASE_REF}..HEAD`], wtPath);
    const dirty = git(['status', '--porcelain'], wtPath);
    const holdsWork = fs.existsSync(path.join(path.dirname(wtPath), KEPT_MARKER)) || !ok(ahead) || Number(ahead.stdout.trim()) > 0 || !ok(dirty) || dirty.stdout.trim() !== '';
    if (holdsWork) { log(`  [refresh] keeping ${wtPath}: it holds work from an earlier run\n`); continue; }
    log(`  [refresh] removing a worktree an earlier run left behind: ${wtPath}\n`);
    git(['worktree', 'remove', '--force', wtPath], repoRoot);
    try { fs.rmSync(path.dirname(wtPath), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    if (branch?.startsWith(BRANCH_PREFIX)) git(['branch', '-D', branch], repoRoot);
  }
  git(['worktree', 'prune'], repoRoot);
}

function readOverrideIds(wt) {
  try { return Object.keys(JSON.parse(fs.readFileSync(path.join(wt, OVERRIDES_PATH), 'utf-8'))); } catch { return []; }
}

function prText({ refreshed, left, refused, gone, orphanOverrides, keptByHand, removed, trimmed, spent, stoppedBy, minutes, error }) {
  const list = (xs) => (xs.length ? xs.map((f) => `\`${f}\``).join(', ') : 'none');
  const title = `chore(requirements): refresh ledger rules (${refreshed.length} file(s) read again, ${gone.length} gone)`;
  const body = [
    'Regenerated by `node scripts/requirements-refresh.mjs` in a throwaway worktree cut from `origin/main`. It changes two generated files',
    `(\`${LEDGER_PATH}\`, \`${MAP_PATH}\`) and nothing else. Never merged automatically.`,
    '',
    `- files read again: ${refreshed.length}`,
    `- files gone (rules removed or trimmed): ${gone.length} (${removed.length} rule(s) removed, ${trimmed.length} trimmed)`,
    `- spend: $${spent.toFixed(4)} (reserved-bound accounting, an upper bound); time: ${minutes.toFixed(1)} min`,
    stoppedBy ? `- stopped early: ${stoppedBy === 'spend' ? 'the spend limit' : stoppedBy === 'time' ? 'the time limit' : 'a batch failed'}${error ? ` (${error})` : ''}` : null,
    '',
    `Left for the next run (${left.length}): ${list(left)}`,
    refused.length ? `\nRefused by the extraction guard (a sensitive path or a link out of the repo): ${list(refused)}` : null,
    orphanOverrides.length ? `\nOverrides in \`${OVERRIDES_PATH}\` that point at a removed rule (reported, not deleted): ${orphanOverrides.map((i) => `\`${i}\``).join(', ')}` : null,
    keptByHand.length ? `\nRules accepted or reworded by hand that this read did not produce. They are kept; check that each still holds, or reject it in \`${OVERRIDES_PATH}\`: ${keptByHand.map((i) => `\`${i}\``).join(', ')}` : null,
  ].filter((x) => x !== null).join('\n');
  return { title, body };
}

/**
 * Run one refresh. Never throws for an expected failure: it returns `{exitCode, outcome, ...}`.
 *
 * @param {object} o
 * @param {string} o.repoRoot the invoking checkout (git plumbing and the code only; its working tree is never touched)
 * @param {number} [o.maxUsd] required unless `dryRun`
 * @param {number} [o.maxMinutes]
 * @param {boolean} [o.dryRun]
 * @param {number} [o.batchSize]
 * @param {typeof spawnRunner} [o.run] runner for git and gh
 * @param {() => number} [o.now] clock in ms
 * @param {string} [o.tmpBase]
 * @param {string} [o.stamp]
 * @param {{extract: Function, gap: Function, pair: Function}} [o.providers] the raw model calls, before the spend limit
 * @param {(wt: string) => void} [o.render] writes the map into the worktree
 * @param {(s: string) => void} [o.log]
 * @param {boolean} [o.quiet] no default logging
 */
export async function runRefresh({
  repoRoot, maxUsd, maxMinutes = DEFAULT_MAX_MINUTES, dryRun = false, batchSize = DEFAULT_BATCH, run = spawnRunner, now = Date.now,
  tmpBase = os.tmpdir(), stamp = defaultStamp(), providers = null, render = defaultRender, log = null, quiet = false,
}) {
  const say = log ?? (quiet ? () => {} : (s) => process.stderr.write(s));
  const git = gitWith(run);
  const done = (exitCode, outcome, extra = {}) => ({ exitCode, outcome, ...extra });

  const inspect = async () => {
    // A dry run changes nothing that outlives it: no lock, no leftovers swept, no PR, and its own worktree prefix. It fetches first,
    // so it reports what the real run would do.
    try { fetchBase({ run, repoRoot, reason: 'the dry run reads the current main' }); } catch (e) { return done(1, 'fetch-failed', { error: e.message }); }
    const work = startBranchWorktree({ run, repoRoot, tmpBase, prefix: 'requirements-dryrun-', baseRef: LANDING_BASE_REF, branch: `chore/requirements-dryrun-${stamp}` });
    try {
      const plan = planWork(work.wt);
      const usd = (plan.selected.length + plan.companions.length) * EXPECTED_USD_PER_FILE;
      say(`  [refresh] dry run: ${plan.selected.length + plan.companions.length} file(s) to read again (${plan.companions.length} only because a rule names them with a changed file), ${plan.gone.length} gone; expected cost about $${usd.toFixed(2)} `
        + `(expected, at ${EXPECTED_USD_PER_FILE * 100} cents a file). Nothing was sent.\n`);
      for (const f of [...plan.selected, ...plan.companions]) say(`    ${f}\n`);
      for (const f of plan.gone) say(`    ${f}  (gone)\n`);
      return done(0, 'dry-run', { selected: plan.selected, companions: plan.companions, gone: plan.gone, expectedUsd: usd });
    } finally { work.discard(); }
  };

  /** What needs doing in `wt`: the gone files, and the covered files whose content does not match their hash, newest change first. */
  function planWork(wt) {
    const ledger = loadLedger({ baseDir: wt, strict: true });
    // Gone means the path does not exist. Any other error (permissions, I/O) is not evidence of deletion: it stops the run.
    const exists = (f) => { try { fs.lstatSync(path.join(wt, f)); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; } };
    const gone = ledger.coveredFiles.filter((f) => !exists(f));
    const dropped = dropGoneFiles(ledger, gone);
    const hashes = dropped.ledger.fileHashes || {};
    // Only a regular file is hashed: a link is never followed here (it could point outside the repo or at a device); it counts as
    // stale and the extraction guard refuses it.
    const wtReal = fs.realpathSync(wt);
    const current = (f) => {
      try {
        const abs = path.join(wt, f);
        const real = fs.realpathSync(abs);   // a link in an intermediate directory counts too
        if (real !== abs && !(real.startsWith(wtReal + path.sep))) return null;
        return fs.lstatSync(abs).isFile() ? contentHash(fs.readFileSync(abs)) : null;
      } catch { return null; }
    };
    const stale = dropped.ledger.coveredFiles.filter((f) => hashes[f] !== current(f));
    const ordered = orderByRecency(run, wt, stale);
    if (ordered.note) say(`  [refresh] note: ${ordered.note}\n`);
    const { batches, companions, unitOf } = groupBatches({ stale: ordered.files, ledger: dropped.ledger, size: batchSize });
    return { ledger, dropped, gone, selected: ordered.files, companions, batches, unitOf, current };
  }

  const execute = async () => {
    const started = now();
    const minutes = () => (now() - started) / 60_000;
    removeLeftovers({ run, repoRoot, log: say });

    try { fetchBase({ run, repoRoot, reason: 'the refresh is cut from the current main' }); } catch (e) { return done(1, 'fetch-failed', { error: e.message }); }

    // An open refresh PR means nobody merged the last one: say so and stop, before any paid call.
    const open = run('gh', ['pr', 'list', '--state', 'open', '--base', BASE_BRANCH, '--json', 'url,title,headRefName', '--limit', '1000'], { cwd: repoRoot, timeoutMs: NET_TIMEOUT_MS });
    if (!ok(open)) return done(1, 'gh-failed', { error: `gh pr list failed: ${why(open)}` });
    let openPrs = [];
    try { openPrs = JSON.parse(open.stdout || '[]'); } catch { return done(1, 'gh-failed', { error: 'gh pr list printed no JSON' }); }
    const existing = openPrs.find((p) => String(p?.headRefName ?? '').startsWith(BRANCH_PREFIX));
    if (existing) {
      say(`  [refresh] a refresh PR is still open: ${existing.url}. Merge or close it first.\n`);
      return done(1, 'open-pr', { prUrl: existing.url });
    }

    // A branch pushed by an earlier run whose PR call failed: open its PR instead of paying again.
    const remote = git(['ls-remote', '--heads', 'origin', `refs/heads/${BRANCH_PREFIX}*`], repoRoot, NET_TIMEOUT_MS);
    if (!ok(remote)) return done(1, 'git-failed', { error: `git ls-remote failed: ${why(remote)}` });
    for (const line of remote.stdout.split('\n')) {
      const branch = /refs\/heads\/(\S+)$/.exec(line.trim())?.[1];
      if (!branch) continue;
      const seen = run('gh', ['pr', 'list', '--state', 'all', '--head', branch, '--json', 'url', '--limit', '1'], { cwd: repoRoot, timeoutMs: NET_TIMEOUT_MS });
      if (!ok(seen)) return done(1, 'gh-failed', { error: `gh pr list failed: ${why(seen)}` });
      let found = [];
      try { found = JSON.parse(seen.stdout || '[]'); } catch { return done(1, 'gh-failed', { error: 'gh pr list printed no JSON' }); }
      if (found.length) continue;
      const title = 'chore(requirements): refresh ledger rules (recovered branch)';
      const body = `An earlier refresh pushed \`${branch}\` and could not open its PR. This opens it. Nothing was regenerated.`;
      const pr = openPr({ run, cwd: repoRoot, branch, title, body });
      const url = ok(pr) ? parsePrUrl(pr.stdout) : null;
      if (!url) { say(`  [refresh] ${branch} has no PR and opening one failed: ${why(pr)}. Open it with: gh pr create --base ${BASE_BRANCH} --head ${branch}\n`); return done(1, 'pr-failed', { branch }); }
      say(`  [refresh] opened the PR of ${branch} (no new spend): ${url}\n`);
      return done(0, 'orphan-branch-pr-opened', { branch, prUrl: url });
    }

    const branch = `${BRANCH_PREFIX}${stamp}`;
    let work;
    try { work = startBranchWorktree({ run, repoRoot, tmpBase, prefix: WORKTREE_PREFIX, baseRef: LANDING_BASE_REF, branch }); } catch (e) { return done(1, 'worktree-failed', { error: e.message }); }
    const { wt } = work;
    let keep = false;
    const markKept = () => { keep = true; try { fs.writeFileSync(path.join(path.dirname(wt), KEPT_MARKER), `${new Date(now()).toISOString()}\n`); } catch { /* best effort */ } };
    try {
      const plan = planWork(wt);
      if (plan.gone.length === 0 && plan.selected.length === 0) {
        say('  [refresh] nothing to refresh: every covered file matches its recorded hash and none is gone.\n');
        return done(0, 'nothing-to-refresh');
      }
      say(`  [refresh] ${plan.selected.length} file(s) to read again, ${plan.gone.length} gone; limit $${maxUsd}, ${maxMinutes} min\n`);
      const orphanOverrides = readOverrideIds(wt).filter((id) => plan.dropped.removed.includes(id));
      for (const id of orphanOverrides) say(`  [refresh] WARN: ${OVERRIDES_PATH} has an entry for ${id}, a rule that is removed (reported, not deleted)\n`);
      if (plan.gone.length) writeLedger(plan.dropped.ledger, { baseDir: wt });

      // One spend limit over every model call.
      const state = { spent: 0, calls: 0, stopped: false };
      const extractModel = resolveModel('latest-gpt');
      const pairModel = resolveModel(PAIRING_SENTINEL);
      const raw = providers ?? defaultProviders(pairModel);
      const extractCall = withBudget(raw.extract, { model: extractModel, maxUsd, state });
      const gapCall = withBudget(raw.gap, { model: extractModel, maxUsd, state });
      const pairCall = withBudget(raw.pair, { model: pairModel, maxUsd, state, systemPrompt: PAIRING_SYSTEM_PROMPT });
      const deps = {
        extract: (a) => extractRequirements({ ...a, call: extractCall, pairCall }),
        classifyBatched: (c, o) => classifyGapsBatched(c, { ...o, call: gapCall }),
        makeCall: async () => pairCall,
      };

      const refused = []; let stoppedBy = null; let failure = null; let batchesDone = 0;
      const queue = plan.batches.map((b) => [...b]);
      const readFiles = new Set();
      const keptByHand = new Set();
      let batchRead = [];
      const refuse = (file, why) => {
        // The rest of its unit is dropped too: reading them without it would remove the rules they share.
        const unit = new Set(plan.unitOf.get(file) ?? [file]);
        refused.push(file);
        return { unit, why };
      };
      const runBatch = async (files) => {
        for (;;) {
          batchRead = files;
          // `extract --files` takes a comma-separated list, so a name with a comma cannot be passed whole: leave it out.
          const comma = files.find((f) => f.includes(','));
          if (comma) {
            const { unit } = refuse(comma);
            say(`  [refresh] ${comma} has a comma in its name and cannot be passed to extract; it and its unit are left for the next run\n`);
            files = files.filter((f) => !unit.has(f));
            if (files.length === 0) return 'empty';
            continue;
          }
          try {
            await cmdExtract(['--files', files.join(',')], wt, deps);
          } catch (e) {
            // One refused path (a link out of the repo, a sensitive target) never made a model call: leave it out and go on.
            if (e?.code === 'PATH_REFUSED' && files.includes(e.file)) {
              say(`  [refresh] refused ${e.file}: ${e.message}\n`);
              // The rest of its unit is dropped too: reading them without the refused file would remove the rules they share with it.
              const { unit } = refuse(e.file);
              for (const f of files) if (unit.has(f) && f !== e.file) say(`  [refresh] ${f} is left for the next run: a rule it shares with ${e.file} cannot be read whole\n`);
              files = files.filter((f) => !unit.has(f));
              if (files.length === 0) return 'empty';
              continue;
            }
            if (state.stopped) return 'spend';
            failure = e.message; return 'failed';
          }
          if (state.stopped) return 'spend';   // a refused call may have fallen back to a weaker rule: this batch is thrown away
          // Every file of the batch must have been read WHOLE: reconciling a half-read file would remove the rules it shares with
          // its unit while its hash still says current.
          try {
            const cand = JSON.parse(fs.readFileSync(path.join(wt, '.requirements', 'candidates.json'), 'utf-8'));
            const covered = new Set(cand.coveredFiles || []);
            const short = files.filter((f) => !covered.has(f));
            if (short.length) { failure = `extraction did not cover ${short.join(', ')} whole`; return 'failed'; }
          } catch (e) { failure = `cannot read the extraction result: ${e.message}`; return 'failed'; }
          try { for (const id of (await cmdReconcile([], wt, { throwOnError: true })).kept) keptByHand.add(id); } catch (e) { failure = e.message; return 'failed'; }
          batchRead = files;
          return 'done';
        }
      };
      while (queue.length) {
        if (state.stopped) { stoppedBy = 'spend'; break; }
        if (minutes() >= maxMinutes) { stoppedBy = 'time'; break; }
        const batch = queue.shift();
        const result = await runBatch(batch);
        if (result === 'spend') { stoppedBy = 'spend'; break; }
        if (result === 'failed') { stoppedBy = 'failure'; break; }
        if (result === 'done') { batchesDone += 1; for (const f of batchRead) readFiles.add(f); }
      }
      const after = loadLedger({ baseDir: wt, strict: true });
      const everything = [...plan.selected, ...plan.companions];
      const refreshed = everything.filter((f) => readFiles.has(f) && !refused.includes(f) && after.fileHashes?.[f] && after.fileHashes[f] === plan.current(f));
      const left = everything.filter((f) => !refreshed.includes(f) && !refused.includes(f));
      const facts = { selected: plan.selected, companions: plan.companions, refreshed, left, refused, gone: plan.gone, orphanOverrides, keptByHand: [...keptByHand].sort(), spent: state.spent, stoppedBy, error: failure, branch };
      say(`  [refresh] ${refreshed.length} read again, ${left.length} left, spend $${state.spent.toFixed(4)} (upper bound), ${minutes().toFixed(1)} min${stoppedBy ? `; stopped by: ${stoppedBy}` : ''}\n`);

      if (batchesDone === 0 && plan.gone.length === 0) {
        say('  [refresh] no batch finished and no file is gone: nothing is published.\n');
        return done(1, 'nothing-finished', facts);
      }

      // Check the result before anything leaves this machine.
      try { render(wt); loadLedger({ baseDir: wt, strict: true }); } catch (e) {
        markKept();
        say(`  [refresh] the map or the schema check failed: ${e.message}\n  The worktree is kept at ${wt} (branch ${branch}). Nothing was pushed.\n`);
        return done(1, 'check-failed', { ...facts, worktree: wt, error: e.message });
      }
      const text = prText({ ...facts, removed: plan.dropped.removed, trimmed: plan.dropped.trimmed, minutes: minutes() });
      try { commitOnly({ run, wt, paths: [LEDGER_PATH, MAP_PATH], title: text.title }); } catch (e) {
        markKept();
        say(`  [refresh] ${e.message}\n  The worktree is kept at ${wt} (branch ${branch}).\n`);
        return done(1, 'commit-failed', { ...facts, worktree: wt, error: e.message });
      }
      try { pushBranch({ run, wt, branch }); } catch (e) {
        markKept();
        say(`  [refresh] ${e.message}\n  The commit is in the worktree ${wt} on branch ${branch}. Push it with:\n    git -C "${wt}" push origin ${branch}:${branch}\n`);
        return done(1, 'push-failed', { ...facts, worktree: wt, error: e.message });
      }
      const pr = openPr({ run, cwd: wt, branch, title: text.title, body: text.body });
      const prUrl = ok(pr) ? parsePrUrl(pr.stdout) : null;
      if (!prUrl) {
        say(`  [refresh] branch ${branch} IS pushed but the PR was not opened (${why(pr)}). Open it with:\n    gh pr create --base ${BASE_BRANCH} --head ${branch} --title "${text.title}"\n`
          + '  The next run opens it by itself and spends nothing.\n');
        return done(1, 'pr-failed', facts);
      }
      say(`  [refresh] opened ${prUrl}\n`);
      return done(stoppedBy === 'failure' ? 1 : 0, 'pr-opened', { ...facts, prUrl });
    } finally {
      work.discard({ keep });
    }
  };

  if (dryRun) return inspect();
  if (!(maxUsd > 0)) throw new Error('runRefresh: maxUsd must be a positive number');
  const mainRoot = (() => { try { return resolveMainRoot(repoRoot); } catch { return repoRoot; } })();
  const lockPath = path.join(mainRoot, '.audit-loop', '.requirements-refresh.lock');
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    // No waiting: a second refresh on this machine exits before any paid call. The lock is held until the PR is open.
    return await withFileLock(lockPath, { maxWaitMs: 0 }, execute);
  } catch (e) {
    if (e instanceof LockTimeoutError && e.lockPath === lockPath) {
      say(`  [refresh] another refresh is running on this machine (${e.heldBy ? `pid ${e.heldBy}` : 'owner unknown'}); nothing was started.\n`);
      return done(1, 'locked');
    }
    throw e;
  }
}

async function main() {
  try { assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'requirements-refresh.mjs' }); } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exitCode = 2; return; }
    throw err;
  }
  const args = parseRefreshArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(HELP); return; }
  if (args.error) { process.stderr.write(`Error: ${args.error}\n\n${HELP}`); process.exitCode = 2; return; }
  assertRepoRoot(import.meta.url);
  // The extract and reconcile commands print status lines to stdout; this CLI's stdout is one JSON line, so they go to stderr.
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => process.stderr.write(chunk, ...rest);
  let res;
  try { res = await runRefresh({ repoRoot: process.cwd(), maxUsd: args.maxUsd, maxMinutes: args.maxMinutes, dryRun: args.dryRun }); } finally { process.stdout.write = realWrite; }
  process.stdout.write(`${JSON.stringify({ outcome: res.outcome, prUrl: res.prUrl ?? null, branch: res.branch ?? null, error: res.error ?? null, refreshed: res.refreshed?.length ?? null, left: res.left?.length ?? null, spent: res.spent ?? null })}\n`);
  process.exitCode = res.exitCode;
}

if (isInvokedAsScript(import.meta.url)) {
  main().catch((err) => { process.stderr.write(`FATAL: ${err.message}\n`); process.exitCode = 1; });
}
