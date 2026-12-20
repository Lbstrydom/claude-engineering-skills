#!/usr/bin/env node
/**
 * @fileoverview Phase E — architecture-map.md renderer.
 *
 * Reads symbol_index + symbol_file_imports + domain_summaries for the
 * active snapshot via direct learning-store imports (this script is part
 * of the symbol-index pipeline, not a downstream skill). Composes the
 * rendered map via lib/arch-render.mjs and atomically writes to
 * docs/architecture-map.md (or --out path).
 *
 * Cloud-off: writes a stub file noting the cloud is disabled.
 *
 * @module scripts/symbol-index/render-mermaid
 */

import '../lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from '../lib/child-process.mjs';
import { atomicWriteFileSync } from '../lib/file-io.mjs';
import { detectRepoStack } from '../lib/repo-stack.mjs';
import { assertKnownFlags, ArgvError } from '../lib/cli-io.mjs';
import {
  initLearningStore,
  isCloudEnabled,
  getRepoIdByUuid,
  getActiveSnapshot,
  listSymbolsForSnapshot,
  listLayeringViolationsForSnapshot,
  computeDriftScore,
  getTopDuplicateClusters,
  getImportersForFiles,
  listFileImportsForSnapshot,
  getGraphCoverage,
  getActiveStoreDescriptor,
} from '../learning-store.mjs';
import { resolveRepoIdentity } from '../lib/repo-identity.mjs';
import { renderArchitectureMap } from '../lib/arch-render.mjs';
import { symbolIndexConfig } from '../lib/config.mjs';
import { decideDriftStatus, loadCopies, DRIFT_STATUS } from '../lib/symbol-index/drift-verdict.mjs';
import { FloorArgError, resolveMinLines, readMinLinesFlag, buildFloorState, floorExitCode } from '../lib/symbol-index/duplicate-floor.mjs';
import { assertRepoRoot } from '../lib/assert-repo-root.mjs';
import { loadDomainRules, loadCoverageConfig } from '../lib/symbol-index/domain-tagger.mjs';
import { graphVerdict } from '../lib/symbol-index/graph-verdict.mjs';
import {
  assessAttributionCoverage, assertAttributionExhaustive,
} from '../lib/symbol-index/graph-coverage.mjs';
import {
  OBSERVED_FILE,
  OBSERVED_VERSION,
  ObservedDepsSchema,
  computeDomainMapDigest,
  computeObservedDomainDepsWithCoverage,
} from '../lib/observed-deps.mjs';
import { isInvokedAsScript } from '../lib/cli-entry.mjs';

/** Every flag this CLI accepts. `assertKnownFlags` rejects anything else. */
export const KNOWN_FLAGS = Object.freeze(['--out', '--min-lines']);

function parseArgs(argv) {
  // Same sweep as refresh.mjs / prune.mjs / remove-legacy-synced.mjs: an
  // ignored flag lets an operator believe they asked for something the CLI
  // never did. `arch:render --dry-run` used to render for real, silently.
  assertKnownFlags(argv, KNOWN_FLAGS, { cli: 'arch:render' });
  // `outExplicit` records whether the operator NAMED the output. Only the
  // default is guarded against tracked files (see resolveMapOutput); a path the
  // operator typed is a deliberate override and always writes.
  const args = { out: 'docs/architecture-map.md', outExplicit: false, floor: null };
  // Same resolver as arch:drift, so the rendered status can be told the same
  // per-run floor. A malformed value is a usage error (exit 2) BEFORE any work,
  // never a quiet INSUFFICIENT_DATA in a published map.
  try {
    args.floor = resolveMinLines({ flag: readMinLinesFlag(argv.slice(2)) });
  } catch (err) {
    if (err instanceof FloorArgError) throw new ArgvError(`arch:render: ${err.message}`);
    throw err;
  }
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--min-lines') { if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) i++; continue; }
    if (argv[i] === '--out') {
      const value = argv[++i];
      // Validate arity here — assertKnownFlags deliberately checks names only.
      // Without this, `--out` with no value put `undefined` into path.resolve
      // and surfaced as an implementation error instead of a CLI diagnostic.
      if (!value || value.startsWith('--')) {
        throw new ArgvError('arch:render: --out requires a file path (e.g. --out docs/architecture-map.md)');
      }
      args.out = value;
      args.outExplicit = true;
    }
  }
  return args;
}

function commitSha() {
  try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().slice(0, 12); }
  catch { return null; }
}

/** Default `spawnSync` runner for {@link isTrackedByGit}; injectable for tests. */
function runGit(args, opts) {
  const r = spawnSync('git', args, { ...opts, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || null };
}

/**
 * Nearest existing ancestor directory of `absPath`, symlinks resolved — so git
 * is asked by the repository that actually OWNS the destination (a nested
 * repo, a submodule, or a symlinked `docs/` into another worktree), not by
 * whichever repo the process happens to run in. Returns null when nothing
 * resolves.
 */
function owningDir(absPath) {
  let dir = path.dirname(absPath);
  let suffix = path.basename(absPath);
  for (;;) {
    try { return { dir: fs.realpathSync(dir), suffix }; } catch { /* try the parent */ }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    // Keep the unresolved tail: a tracked map whose docs/ was deleted from the
    // working tree must still be queried as docs/architecture-map.md.
    suffix = path.join(path.basename(dir), suffix);
    dir = parent;
  }
}

/**
 * Positive proof that no repository applies: git's env-based repo selection is
 * unset AND every ancestor's `.git` is definitely absent (`lstat` ENOENT /
 * ENOTDIR — a dangling symlink or an access error is "something is there").
 */
function provablyNoRepo(dir) {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return false;
  for (let d = dir; ; d = path.dirname(d)) {
    try { fs.lstatSync(path.join(d, '.git')); return false; }
    catch (err) { if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return false; }
    if (path.dirname(d) === d) return true;
  }
}

/**
 * Who owns `absPath`: `tracked` | `untracked` | `not-a-repo` | `indeterminate`.
 *
 * Classified from the exit code, stdout and the filesystem — never from git's
 * message text, which is localised and version-dependent. The query runs in the
 * nearest existing ancestor of the REAL destination so the owning repository
 * answers; `GIT_INDEX_FILE` is scrubbed so an alternate index (set by some
 * hooks) cannot stand in for the checkout's own. `git ls-files -z -- <abs>`
 * exits 0 and lists the path iff it is tracked (an ignored or unknown file
 * lists nothing). On a non-zero exit "no repository" must be PROVEN
 * ({@link provablyNoRepo}); anything else — a repo whose query failed (dubious
 * ownership, corruption, submodule boundary), a dangling `.git`, GIT_DIR in
 * the env — is `indeterminate`, so an operational git failure can only ever
 * skip a write.
 *
 * @param {string} absPath — the absolute path the renderer would write
 * @param {(args: string[], opts: object) => {status:number|null, stdout:string, stderr:string, error:Error|null}} [exec]
 * @returns {{state: 'tracked'|'untracked'|'not-a-repo'|'indeterminate', detail?: string}}
 */
export function isTrackedByGit(absPath, exec = runGit) {
  const owner = owningDir(absPath);
  if (owner === null) return { state: 'indeterminate', detail: `no existing directory above ${absPath}` };
  const { dir } = owner;
  const real = path.join(dir, owner.suffix);
  // Repository discovery must come from the destination's own location, never
  // from variables a hook or caller exported for a DIFFERENT repo or index.
  const env = { ...process.env, LC_ALL: 'C' };
  for (const k of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  const r = exec(['ls-files', '-z', '--', real], { cwd: dir, env });
  if (r.error) return { state: 'indeterminate', detail: r.error.message };
  if (r.status === 0) return { state: r.stdout.length > 0 ? 'tracked' : 'untracked' };
  if (provablyNoRepo(dir)) return { state: 'not-a-repo' };
  return { state: 'indeterminate', detail: String(r.stderr).trim().split('\n')[0] || `git exited ${r.status}` };
}

/**
 * Decide whether the map may be written. A consumer may legitimately TRACK
 * `docs/architecture-map.md`; the maintenance check runs this renderer from a
 * pre-push hook, and rewriting a tracked file dirties the consumer's checkout
 * on every push (upstream c9ebd9f9). Only the DEFAULT output is guarded:
 * `--out <path>` is the operator's explicit override and always writes.
 *
 * @param {{outPath: string, outExplicit: boolean, ownership: () => {state: string, detail?: string}}} o
 *   `ownership` is lazy so an explicit `--out` never consults git.
 * @returns {{outPath: string|null, warning: string|null}} null path = skip every map write
 */
export function resolveMapOutput({ outPath, outExplicit, ownership }) {
  if (outExplicit) return { outPath, warning: null };
  const { state, detail } = ownership();
  if (state === 'untracked' || state === 'not-a-repo') return { outPath, warning: null };
  const why = state === 'tracked'
    ? `${outPath} is TRACKED by git, so the renderer will not rewrite it`
    : `could not determine whether ${outPath} is tracked by git (${detail}), so the renderer will not risk rewriting it`;
  return {
    outPath: null,
    warning: `arch:render: SKIPPED map write — ${why}.\n`
      + `  To stop tracking it: \`git rm --cached docs/architecture-map.md\` AND add it to .gitignore (ignoring alone does not untrack).\n`
      + `  To refresh a deliberately tracked map by hand (this MODIFIES the tracked file): \`npm run arch:render -- --out docs/architecture-map.md\`.\n`,
  };
}

/** The final-render write seam; a null path means the guard skipped the map. */
export function writeMapOutput(outPath, markdown) {
  if (outPath === null) return false;
  atomicWriteFileSync(outPath, markdown);
  return true;
}

/**
 * The map's drift status, from the same decision as `arch:drift` (drift-verdict.mjs) so the two cannot
 * disagree; the only difference is the name of "not measured". It never throws or exits: a list or read
 * problem becomes INSUFFICIENT_DATA with its reason on stderr, and the render carries on
 * (docs/plans/drift-new-copies-rule.md section 2.4).
 *
 * @param {object} a
 * @param {object|null} a.drift       the drift_score payload, or null when that read failed
 * @param {number} a.threshold
 * @param {object} a.load             loadCopies inputs: {root, commitSha, repoId, refreshId, getClusters}
 * @param {Function} [a.loadCopiesFn] injected for tests
 * @param {(m: string) => void} [a.log]
 * @returns {Promise<'GREEN'|'AMBER'|'RED'|'INSUFFICIENT_DATA'>}
 */
export async function resolveMapDriftStatus({ drift, threshold, load, loadCopiesFn = loadCopies, log = (m) => process.stderr.write(m) }) {
  const named = (st) => (st === DRIFT_STATUS.UNKNOWN ? 'INSUFFICIENT_DATA' : st);
  const scoreOnly = () => named(decideDriftStatus({ mode: 'score', score: drift?.score, threshold }).status);
  let copiesLoad;
  try {
    copiesLoad = await loadCopiesFn(load);
  } catch (err) {
    log(`arch:render: copies check failed (${err.message}); drift status unavailable\n`);
    return 'INSUFFICIENT_DATA';
  }
  if (copiesLoad.kind === 'absent') return scoreOnly();
  if (copiesLoad.kind === 'invalid') {
    log(`arch:render: .audit-loop/duplicate-copies.json is invalid (${copiesLoad.reason}); drift status unavailable\n`);
    return 'INSUFFICIENT_DATA';
  }
  if (copiesLoad.kind === 'unmeasured') {
    log(`arch:render: copies not measured (${copiesLoad.reason}: ${copiesLoad.detail}); drift status unavailable\n`);
    return 'INSUFFICIENT_DATA';
  }
  return named(decideDriftStatus({
    mode: 'list', newCopies: copiesLoad.assessment.new.length,
    violations: drift?.layering_violations, score: drift?.score, threshold,
  }).status);
}

/**
 * R3-H1/H2: remove any lingering observed-deps file. Called from every
 * early-exit path so the dashboard never reads a stale envelope when
 * arch:render couldn't produce a fresh one (cloud-off, no repo, no
 * active snapshot). Idempotent + silent when no file present.
 */
function cleanupStaleObservedDeps(repoRoot) {
  const observedPath = path.join(repoRoot, OBSERVED_FILE);
  try {
    if (fs.existsSync(observedPath)) {
      fs.unlinkSync(observedPath);
      process.stderr.write(`arch:render: cleared stale ${OBSERVED_FILE} (render aborted before observed-deps step)\n`);
    }
    return true;
  } catch (err) {
    process.stderr.write(`arch:render: failed to clear ${OBSERVED_FILE} — ${err.message}\n`);
    // Logging the failure and returning was survivable when this file held
    // only `deps`. It is not now: the envelope carries a COVERAGE VERDICT, so
    // a surviving stale file can report `verified` for a render that failed
    // before measuring anything — green without having checked, which is the
    // exact class this feature exists to end (round-1 Cluster B audit, HIGH).
    //
    // If the file cannot be removed, NEUTRALISE it: overwrite with content the
    // reader rejects. `readObservedEnvelope` classifies a schema failure as
    // `schema-invalid` → observedAvailable:false → manual-only + a warning,
    // which is precisely the fail-safe deletion was there to achieve. Writing
    // a well-formed envelope instead would require fabricating a refreshId and
    // a digest — inventing provenance to express "we have none".
    try {
      fs.writeFileSync(observedPath,
        JSON.stringify({
          __invalidated: true,
          reason: 'arch:render aborted before the observed-deps step and could not remove this file',
          invalidatedAt: new Date().toISOString(),
        }, null, 2) + '\n');
      process.stderr.write(`arch:render: could not delete ${OBSERVED_FILE}; invalidated it in place instead\n`);
      return true;
    } catch (err2) {
      process.stderr.write(
        `arch:render: FATAL — ${OBSERVED_FILE} is stale, undeletable AND unwritable (${err2.message}). `
        + `Downstream readers would consume a stale coverage verdict; refusing to exit 0.\n`
      );
      return false;
    }
  }
}

/**
 * Cleanup, or die trying.
 *
 * Every caller's exit-0 is conditional on the stale envelope being gone or
 * neutralised. Exiting 0 with a readable stale coverage verdict on disk is
 * worse than failing the command: the dashboard and the gate would both
 * consume it as current. §2.1.6 reserves non-zero for a genuine tool error,
 * and "cannot invalidate a stale artifact" is exactly that — it is not a
 * coverage verdict, so it does not violate the never-abort-the-chain rule
 * (which exists so a DEGRADED graph still renders, not so an unwritable disk
 * passes silently).
 */
function cleanupOrFail(repoRoot) {
  if (!cleanupStaleObservedDeps(repoRoot)) process.exit(1);
}

/**
 * Gemini-R3-M3 (split-brain prevention): when an early-exit aborts the
 * render before we can produce a fresh `architecture-map.md`, replace any
 * prior markdown with a stub so the architecture-map artifact and the
 * (deleted) observed-deps file are CONSISTENTLY unavailable rather than
 * presenting half-stale state to the dashboard.
 */
export function writeAbortStub(outPath, identityName, reason, hint) {
  // null = the tracked-output guard skipped the map (resolveMapOutput); a stub
  // must not overwrite a file the consumer tracks any more than a render may.
  if (outPath === null) return false;
  const stub = [
    '<!-- audit-loop:architectural-map -->',
    `# Architecture Map — ${identityName}`,
    '',
    `- Generated: ${new Date().toISOString()}   commit: ${commitSha() || 'unknown'}   refresh_id: none`,
    `- Status: ${reason}`,
    '',
    hint,
    '',
  ].join('\n');
  // Gemini-R4-G2: do NOT swallow the write failure. If the stub can't be
  // persisted (disk full, permissions, etc.), the main() top-level .catch()
  // exits with code 1 instead of pretending the abort was "graceful". The
  // dashboard then sees the non-zero exit and the operator gets the real
  // error rather than a silently stale architecture-map.
  atomicWriteFileSync(outPath, stub);
  return true;
}

/**
 * The artifact-consistency failure path, extracted so it can be EXECUTED by a
 * test rather than asserted on as source text.
 *
 * The consolidated gate flagged the original inline version twice: once as a
 * (false-positive) claim that `writeAbortStub` could mask the original error,
 * and once — correctly — because the guards read this file as a string and
 * matched token order, which cannot verify runtime behaviour and could not have
 * settled the first claim either way. Injectable dependencies make all three
 * branches directly testable with fakes.
 *
 * Contract, in every branch: the ORIGINAL `err` is what re-throws. It is the
 * one that explains why the render died; a cleanup or stub problem is
 * additional information, never a replacement. Returning normally from here
 * would convert a failed render into a silent success.
 *
 * @param {Error} err — the original failure; always re-thrown
 * @param {object} o
 * @param {string} o.repoRoot
 * @param {string} o.outPath
 * @param {string} o.identityName
 * @param {(root: string) => boolean} [o.cleanup] — injected for tests
 * @param {Function} [o.writeStub] — injected for tests
 * @param {(msg: string) => void} [o.log] — injected for tests
 * @returns {never}
 */
export function handleRenderFailure(err, {
  repoRoot, outPath, identityName,
  cleanup = cleanupStaleObservedDeps,
  writeStub = writeAbortStub,
  log = (m) => process.stderr.write(m),
}) {
  // Cleanup FIRST, then stub. A stub beside a live stale envelope is worse than
  // the untouched pair: the stub asserts "no map" while the envelope still
  // claims coverage — the split-brain writeAbortStub exists to prevent. So on a
  // cleanup failure the stub is deliberately skipped.
  //
  // cleanupStaleObservedDeps (the bool primitive), NOT cleanupOrFail: the latter
  // exits 1 on failure, which here would discard `err` and report the cleanup
  // problem as though it were the reason the render died.
  if (!cleanup(repoRoot)) {
    log(`arch:render: could NOT clear stale ${OBSERVED_FILE} after a failed render — `
      + `it may still be read as current; abort stub deliberately NOT written\n`);
    throw err;
  }
  try {
    writeStub(outPath, identityName, 'render-failed',
      'The render failed partway through. Both this map and the observed-deps\n'
      + 'envelope have been cleared so neither is read as current. Re-run\n'
      + '`npm run arch:render` once the underlying failure is resolved.');
  } catch (stubErr) {
    // A stub-write failure must NOT escape: it would replace the original error
    // and hide why the render actually died.
    log(`arch:render: abort stub write failed — ${stubErr.message}\n`);
  }
  throw err;
}

async function main() {
  assertRepoRoot(import.meta.url);
  const args = parseArgs(process.argv);
  const repoRoot = process.cwd();
  // The guard is re-evaluated at EVERY map write (render, stub, failure stub), not
  // once up front: the render awaits the store for a long time, and a map staged
  // meanwhile must not be overwritten on a stale "untracked" verdict. A null path
  // means the map write is skipped; the observed-deps work is independent and
  // still runs. The check uses the same absolute path that is written.
  const absOut = path.resolve(args.out);
  let warned = false;
  const decideOut = () => {
    const g = resolveMapOutput({
      outPath: absOut, outExplicit: args.outExplicit, ownership: () => isTrackedByGit(absOut),
    });
    if (g.warning && !warned) { process.stderr.write(g.warning); warned = true; }
    return g.outPath;
  };
  decideOut(); // up front too: warn before the slow store init
  await initLearningStore();

  const identity = resolveRepoIdentity(repoRoot);

  if (!await isCloudEnabled()) {
    // Gemini-R2-M3-stub: clear stale observed-deps BEFORE writing the
    // stub. If the stub write throws, the stale envelope is already gone —
    // the dashboard can't accidentally consume both the old observed file
    // AND the new cloud-disabled stub.
    cleanupOrFail(repoRoot);
    const stubbed = writeAbortStub(decideOut(), identity.name, 'cloud-disabled — run `npm run arch:refresh` to populate',
      'Architectural memory cloud store is not configured for this repo.\n' +
      'Set `AUDIT_DB_URL` (Supabase Dashboard → Connect → Session pooler)\n' +
      'in `.env`, then `npm run arch:refresh`. The legacy\n' +
      '`SUPABASE_AUDIT_*` triplet was sunset in postgres-parity M4.');
    process.stderr.write(`arch:render: cloud disabled — ${stubbed ? `wrote stub to ${absOut}` : 'map write skipped'}\n`);
    process.exit(0);
  }

  const repo = await getRepoIdByUuid(identity.repoUuid);
  if (!repo) {
    cleanupOrFail(repoRoot);
    const stubbed = writeAbortStub(decideOut(), identity.name, 'repo-not-registered',
      'Repo not found in architectural-memory store. Run `npm run arch:refresh` first.');
    process.stderr.write(`arch:render: repo not found in store — ${stubbed ? 'wrote stub' : 'map write skipped'}, run \`npm run arch:refresh\` first\n`);
    process.exit(0);
  }
  const snap = await getActiveSnapshot(repo.id);
  if (!snap?.refreshId) {
    cleanupOrFail(repoRoot);
    const stubbed = writeAbortStub(decideOut(), identity.name, 'no-active-snapshot',
      'Repo is registered but has no active snapshot. Run `npm run arch:refresh` first.');
    process.stderr.write(`arch:render: no active snapshot — ${stubbed ? 'wrote stub' : 'map write skipped'}, run \`npm run arch:refresh\` first\n`);
    process.exit(0);
  }

  // ── Artifact-consistency window (silent-success-cluster KD-1) ──────────
  // Everything below can INVALIDATE the observed-deps envelope and the map.
  // Above this point a failure is a usage/config error and the prior pair is
  // still valid — clearing it there would turn a bad flag into data loss.
  // From here a throw must leave BOTH artifacts consistently unavailable,
  // which is the same invariant the early returns already enforce via
  // cleanupOrFail + writeAbortStub; only its coverage was partial.
  try {
    // Page through all symbols. Default cap raised from 5000 → 50000 (was
    // silently truncating wine-cellar at 5377). Configurable via env var
    // for huge monorepos; loud warning to stderr if the cap is hit so the
    // user knows the rendered map is incomplete.
    const cap = symbolIndexConfig.renderMaxSymbols;
    const allSymbols = [];
    let offset = 0;
    let truncatedAtCap = false;
    while (allSymbols.length < cap) {
      const remaining = cap - allSymbols.length;
      const pageLimit = Math.min(500, remaining);
      const page = await listSymbolsForSnapshot({ repoId: repo.id, refreshId: snap.refreshId, limit: pageLimit, offset });
      if (!page || page.length === 0) break;
      allSymbols.push(...page);
      if (page.length < pageLimit) break;
      offset += pageLimit;
    }
    // Probe whether more rows exist beyond our cap so we can warn.
    if (allSymbols.length === cap) {
      const probe = await listSymbolsForSnapshot({ repoId: repo.id, refreshId: snap.refreshId, limit: 1, offset: cap });
      if (probe && probe.length > 0) {
        truncatedAtCap = true;
        process.stderr.write(`arch:render: WARN — symbol cap of ${cap} hit; some symbols not rendered. Raise ARCH_RENDER_MAX_SYMBOLS env var to include more.\n`);
      }
    }

    const violations = await listLayeringViolationsForSnapshot(snap.refreshId, repo.id);
    // R1 H8/M8: do NOT silently substitute score=0 on RPC failure — that gives
    // a false GREEN signal in a rendered surface humans trust. Surface the
    // failure as a distinct status so the document tells the truth.
    let drift = { score: 0 };
    let scoreRead = false;
    let driftStatus;
    const threshold = symbolIndexConfig.driftThreshold;
    // Same floor policy as arch:drift: the floor was resolved (flag > env > default)
    // in parseArgs, so a malformed value never reaches here. An opted-in floor the
    // store cannot honour is a usage/setup error (exit 2), not INSUFFICIENT_DATA.
    {
      try {
        const scoreWith = (minLines) => computeDriftScore({
          repoId: repo.id, refreshId: snap.refreshId,
          simDup: symbolIndexConfig.driftSimDup,
          simName: symbolIndexConfig.driftSimName,
          minLines,
        });
        try {
          drift = await scoreWith(args.floor.minLines);
        } catch (floorErr) {
          if (floorErr.code !== 'FLOOR_UNSUPPORTED') throw floorErr;
          if (floorExitCode(buildFloorState(args.floor, { unsupported: true })) === 2) {
            throw new ArgvError(`arch:render: --min-lines ${args.floor.minLines} (${args.floor.source}) needs the floor migration, which this store has not applied; migrate it or pass --min-lines 0`);
          }
          process.stderr.write(`arch:render: floor migration not applied on this store; rendering the un-floored score\n`);
          drift = await scoreWith(0);
        }
        // A missing / non-numeric score is an unavailable measurement, never 0 (=GREEN).
        scoreRead = true;
      } catch (err) {
        if (err?.code === 'ARGV_ERROR') throw err;
        process.stderr.write(`arch:render: drift_score RPC failed: ${err.message}\n`);
      }
    }
    // The score read alone does not decide the status any more: a recorded list of known copies, when the
    // repo has one, does. A failed score read is passed as null, so a NEW copy still reads RED and anything else
    // reads INSUFFICIENT_DATA, never GREEN.
    driftStatus = await resolveMapDriftStatus({
      drift: scoreRead ? drift : null, threshold,
      load: {
        root: repoRoot, commitSha: snap.commitSha ?? null, repoId: repo.id, refreshId: snap.refreshId,
        getClusters: getTopDuplicateClusters,
      },
    });
    const status = driftStatus;

    // Plan v6 §2.5 — generate (or reuse cached) per-domain summaries
    // before render. Best-effort — if Haiku/Anthropic key is missing
    // OR Supabase write fails, render proceeds with empty summaries.
    let domainSummaries = new Map();
    try {
      const { summariseDomains } = await import('./summarise-domains.mjs');
      const r = await summariseDomains({ repoId: repo.id, refreshId: snap.refreshId });
      for (const [d, v] of r.summaries) domainSummaries.set(d, v.summary);
      process.stderr.write(`arch:render: domain summaries — total=${r.stats.total} cached=${r.stats.cacheHits} fresh=${r.stats.fresh} failed=${r.stats.failed}\n`);
    } catch (err) {
      process.stderr.write(`arch:render: domain summaries skipped — ${err.message}\n`);
    }

    // Plan v6 §2.6 — fetch file-level importers for "Where used" column.
    // Best-effort — if symbol_file_imports is empty (pre-feature snapshot)
    // the map is empty; renderer falls back to "(unknown)" markers via
    // importGraphPopulated flag.
    //
    // Audit-Gemini-G3: initialize to null (NOT new Map()). On RPC failure
    // the renderer must OMIT the column entirely, not render every symbol
    // as "(internal)" which would silently lie about all importer data.
    let importerMap = null;
    try {
      const allFilePaths = Array.from(new Set(allSymbols.map(s => s.filePath)));
      importerMap = await getImportersForFiles({
        refreshId: snap.refreshId, repoId: repo.id, paths: allFilePaths,
      });
    } catch (err) {
      importerMap = null;  // explicit — fail-safe to omit column
      process.stderr.write(`arch:render: importers fetch failed — ${err.message}; column omitted to avoid false-leaf labels\n`);
    }

    // Which non-JS/TS stacks does this repo actually carry? `stackKinds` (not
    // `stack`) is the right field: a repo with a package.json AND .java sources
    // reports stack='js-ts' — it clears the gate and its Java half is dropped
    // just as silently as a mixed repo's Python half, which the coarser `stack`
    // enum cannot express. Cheap + pure (markers + a bounded git ls-files).
    //
    // Scoped to stacks that define a SYMBOL namespace someone could duplicate.
    // `postgres` is deliberately excluded: the banner exists so an absent symbol
    // is not misread as nonexistent, and migration DDL is not a symbol space
    // arch-memory reasons about — including it would fire on every repo with a
    // supabase/migrations dir (this one), and a banner that always fires is one
    // nobody reads.
    // Best-effort, like the domain-summary and importer steps above: this is an
    // advisory banner input, and a stack-detection failure must not abort a
    // render that would otherwise succeed. It also sits in the window BETWEEN
    // the early-return cleanups and the observed-deps step's own try/catch — a
    // throw here would reach the top-level fatal handler, which does NOT clear a
    // prior observed-deps envelope, so an unguarded call would let a banner
    // lookup strand a stale coverage verdict on disk. Degrade to "no banner".
    let unindexedStackKinds = [];
    try {
      // Python is indexed since the Python parser stage
      // (docs/plans/python-arch-memory-indexing.md); a missing interpreter is
      // reported by the coverage verdict, not by this banner.
      const SYMBOL_BEARING_STACKS = new Set(['java', 'csharp']);
      unindexedStackKinds = detectRepoStack(repoRoot).stackKinds
        .filter(k => SYMBOL_BEARING_STACKS.has(k));
    } catch (err) {
      process.stderr.write(`arch:render: stack detection failed — ${err.message}; partial-coverage banner omitted\n`);
    }

    const { markdown, bytesWritten } = renderArchitectureMap({
      repoName: identity.name,
      generatedAt: new Date().toISOString(),
      commitSha: commitSha(),
      refreshId: snap.refreshId,
      drift: drift.score,
      threshold,
      status,
      symbols: allSymbols,
      violations,
      dupSymbolIds: new Set(),
      renderedSymbolCap: truncatedAtCap ? cap : null,
      domainSummaries,
      importerMap,
      importGraphPopulated: snap.importGraphPopulated === true,
      unindexedStackKinds,
      // This document renders from the CLOUD symbol_index and more than one
      // store is legitimately reachable, so it says which one it read.
      store: getActiveStoreDescriptor(),
    });

    const finalOut = decideOut();
    if (writeMapOutput(finalOut, markdown)) {
      process.stderr.write(`arch:render: wrote ${finalOut} (${bytesWritten} bytes, ${allSymbols.length} symbols, ${violations.length} violations)\n`);
    }

    // Plan: docs/plans/observed-domain-deps.md §6 — write the observed-deps
    // envelope from the DB import graph. Best-effort; thrown errors here must
    // not abort the markdown render that already succeeded above.
    const observedPath = path.join(repoRoot, OBSERVED_FILE);
    try {
      // R1-M7: distinguish "snapshot's import graph is populated but empty"
      // (write a valid empty envelope) from "snapshot has no import graph at
      // all" (delete any stale prior file). A populated graph with zero
      // cross-domain edges IS current data — the dashboard should consume it,
      // not fall back to manual-only via 'absent'.
      if (snap.importGraphPopulated === true) {
        const edges = await listFileImportsForSnapshot(snap.refreshId, repo.id);
        const rules = loadDomainRules(repoRoot);
        const coverageConfig = loadCoverageConfig(repoRoot);
        // The attribution layer is measured HERE because this is where domain
        // rules meet persisted edges — those buckets cannot exist upstream.
        // The extraction layer travels from the DB because its buckets
        // (external/selfEdge/escaping) are dropped before the DB write and are
        // not recomputable downstream (§2.1.2).
        const { deps, buckets, untaggedSamples } = computeObservedDomainDepsWithCoverage(
          edges, rules, { sampleCap: coverageConfig.sampleCap },
        );
        const attribution = assessAttributionCoverage({
          buckets, sampleCap: coverageConfig.sampleCap, untaggedSamples,
        });
        const exhaustive = assertAttributionExhaustive(attribution, edges.length);
        if (!exhaustive.ok) {
          process.stderr.write(`arch:render: WARNING attribution buckets do not account for `
            + `every persisted edge (counted ${exhaustive.actual}, persisted ${exhaustive.expected}) `
            + `— a drop site was added without a bucket\n`);
        }

        // Extraction coverage was measured by a DIFFERENT process (extract.mjs,
        // via refresh.mjs). A missing row means we do not know — which maps to
        // `unknown`/`not_measured`, never to `verified`. Absence is not evidence
        // of cleanliness.
        const persisted = await getGraphCoverage(snap.refreshId, repo.id);
        const extraction = persisted?.extraction ?? null;
        const stale = persisted?.stale === true;
        const verdict = graphVerdict({ extraction, attribution, stale, config: coverageConfig });

        const envelope = {
          version: OBSERVED_VERSION,
          refreshId: snap.refreshId,
          domainMapDigest: computeDomainMapDigest(rules),
          generatedAt: new Date().toISOString(),
          deps,
          coverage: {
            schemaVersion: 1,
            verdict,
            // Provenance stays with the run that MEASURED it, which is not this
            // refresh when the row was copied forward.
            measuredAt: persisted?.measuredAt ?? new Date().toISOString(),
            refreshId: persisted?.refreshId ?? snap.refreshId,
            stale,
            extraction,
            attribution,
          },
        };
        // R4-M2: validate at write time too. If computeObservedDomainDeps ever
        // produces a malformed shape, fail loudly before persisting; the reader
        // already validates so producer/consumer share the same schema.
        ObservedDepsSchema.parse(envelope);
        // R2-M4: ensure parent dir exists. `.audit-loop/` is committed in
        // source-repo, but a fresh-cloned consumer could theoretically lack it.
        fs.mkdirSync(path.dirname(observedPath), { recursive: true });
        atomicWriteFileSync(observedPath, JSON.stringify(envelope, null, 2) + '\n');
        const edgeCount = Object.values(deps).reduce((n, l) => n + l.length, 0);
        // This line used to report ONLY what survived — `N domains, M edges` —
        // which is the false-authority surface this whole feature exists to end.
        // It now leads with the verdict and names what was dropped.
        const dropped = attribution.edges;
        const untagged = dropped.untaggedFrom + dropped.untaggedTo + dropped.untaggedBoth;
        process.stderr.write(
          `arch:render: wrote ${OBSERVED_FILE} — coverage ${verdict.status.toUpperCase()}`
          + `${verdict.reason ? ` (${verdict.reason})` : ''}`
          + `${stale ? ' [copied forward]' : ''}\n`
        );
        process.stderr.write(
          `arch:render:   surviving: ${Object.keys(deps).length} domains, ${edgeCount} edges`
          + ` · dropped: ${untagged} untagged, ${dropped.sameDomain} same-domain`
          + `${dropped.malformed ? `, ${dropped.malformed} malformed` : ''}`
          + `${extraction ? ` · extraction ${extraction.cruised}/${extraction.eligible}` : ' · extraction NOT MEASURED'}\n`
        );
      } else if (fs.existsSync(observedPath)) {
        fs.unlinkSync(observedPath);
        process.stderr.write(`arch:render: removed stale ${OBSERVED_FILE} (snapshot import graph not populated)\n`);
      } else {
        process.stderr.write(`arch:render: skipped ${OBSERVED_FILE} — snapshot import graph not populated\n`);
      }
    } catch (err) {
      // Gemini-G2: an RPC / write failure here must NOT leave a stale envelope
      // on disk that the dashboard would consume as current. Best-effort
      // cleanup of any prior file so the reader falls back to manual-only.
      process.stderr.write(`arch:render: observed deps failed — ${err.message}; clearing any stale envelope\n`);
      cleanupOrFail(repoRoot);
    }
  } catch (err) {
    handleRenderFailure(err, { repoRoot, outPath: decideOut(), identityName: identity.name });
  }
}

// Run as a CLI only. main() OVERWRITES the committed docs/architecture-map.md,
// and this module is imported by tests/cli-unknown-flags.test.mjs for its
// KNOWN_FLAGS export — without this guard, that import runs main() and, with a
// real AUDIT_DB_URL set, would render + overwrite the artifact for real (safe
// today only because the test env has the store off). Same module-scope-main
// coupling fixed in build-manifest.mjs / refresh.mjs.
const isMain = isInvokedAsScript(import.meta.url);

if (isMain) {
  main().catch(err => {
    // A usage mistake is not an operational failure: exit 2 with the message
    // alone (a stack trace buries the one line the operator needs to read).
    // Same contract as prune.mjs / refresh.mjs — 2 = bad input, 1 = tool error.
    if (err?.code === 'ARGV_ERROR') {
      // No prefix added here: both argv-error sources already lead with
      // "arch:render:", and prefixing again yields "arch:render: arch:render:".
      process.stderr.write(`${err.message}\n`);
      process.exit(2);
    }
    process.stderr.write(`arch:render: fatal: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}
