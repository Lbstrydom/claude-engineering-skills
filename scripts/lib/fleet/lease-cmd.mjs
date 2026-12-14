/**
 * @fileoverview `fleet lease <acquire|attach|release|status|announce|peak>`: the verb over the machine-wide lease
 * (`lease.mjs`). It parses, runs each sub-command as one transaction, and renders; every POLICY rule lives in the pure
 * module. It also owns the one forced recovery of an unreadable file, because that is a decision about the CLI's own
 * input (`--force --reason`), and `leaseForNext`, the reader `fleet next` calls.
 *
 * Exit codes follow the fleet map: 0 ok, 3 refused (the slot is held, a window overlaps, nothing can verify an
 * expired holder, a limit, not the holder), 1 error (lock contention, an unreadable or newer-version file, a write
 * failure), 2 argv.
 *
 * Plan: docs/plans/fleet-machine-lease.md.
 *
 * @module scripts/lib/fleet/lease-cmd
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArgvError } from '../cli-io.mjs';
import { atomicWriteFileSync } from '../file-io.mjs';
import { LEASE_RUN_TOKEN_ENV, exitCodeForSignal, launcherWatch, runUnderLease } from './lease-run.mjs';
import { runChild, describeSpawnFailure } from './lease-spawn.mjs';
import { cpuSaturationLine, machineCpu, pinnedCpu, sampleTree } from './lease-cpu.mjs';
import { HostLoadConfigError, assessHostLoad, hostGateDisabled, measureAndAssess } from '../host-load.mjs';
import { heavyStartVerdict } from './lease-verdict.mjs';
import { hostAssessmentFor, hostGateFromEnv, slot2Limits, withHost } from './lease-host.mjs';
import { repoIdentity } from './lease-identity.mjs';

// Re-exported: callers that imported it from here keep working (it moved to lease-identity.mjs to keep its closure small).
export { repoIdentity };
import { CI_MARKER_ENV, ciMarkerLines, declaredCiMarker, readCiMarkers, withCiMarkers } from './lease-ci-marker.mjs';
import { failed, ok, refused, selfId } from './commands.mjs';
import { gitCommonDir, runGit } from './git-facts.mjs';
import {
  LIMITS, LeaseConfigError, measureSlotWaits, repoLabel, decideAcquire, decideAnnounce, decideAttach, decideClearWindow, decideGrant, decideRelease, decideSlotsConfig, decideTurnConfig, decideWait, defaultProbe,
  formatPeakRange, machineDir, nextLines, parsePeakHours, peakState, readLease, recoverUnreadable, renderLog, renderStatus, repoKeyOf, stuckLines, summarise,
  transactLease, turnKeptText,
} from './lease.mjs';

export const SUBS = Object.freeze(['acquire', 'attach', 'release', 'status', 'announce', 'peak', 'wait', 'log', 'grant', 'turn', 'run', 'slots']);

/** The flags each sub-command accepts (besides `--json`); anything else is an argument error, never ignored. */
export const ALLOWED = Object.freeze({
  acquire: ['--kind', '--for', '--pid', '--token', '--note', '--id'],
  attach: ['--pid', '--token', '--id'],
  release: ['--token', '--id', '--force', '--reason', '--end-turn', '--dormant'],
  status: [],
  announce: ['--kind', '--from', '--until', '--note', '--id', '--clear-window', '--over-held', '--over-turn'],
  peak: ['--hours', '--clear'],
  wait: ['--for', '--cancel', '--note', '--id'],
  log: ['--limit'],
  grant: ['--window', '--from', '--until', '--to', '--id'],
  turn: ['--minutes', '--clear'],
  slots: ['--count', '--clear'],
  run: ['--kind', '--for', '--wait', '--timeout', '--end-turn', '--note', '--id', '--priority', '--outcome-file', '--ci'],
});

const hhmm = (d) => `${d.toISOString().slice(11, 16)}Z`;

function wholeNumber(flags, name) {
  if (flags[name] === undefined) return undefined;
  const s = String(flags[name]).trim();
  if (!/^\d{1,9}$/.test(s)) throw new ArgvError(`fleet lease: ${name} must be a whole number (got ${JSON.stringify(flags[name])})`);
  return Number(s);
}

const text = (v) => (v === undefined ? undefined : String(v));

function checkFlags(sub, flags) {
  const bad = Object.keys(flags).filter((f) => f !== '--json' && !ALLOWED[sub].includes(f));
  if (bad.length) throw new ArgvError(`fleet lease ${sub}: ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not accepted here (accepted: ${['--json', ...ALLOWED[sub]].join(', ')})`);
}

/** A refusal from the pure module → the fleet result. `bad-request` is the caller's argument error. */
function fromDecision(d, sub, cmd) {
  if (d.code === 'bad-request') throw new ArgvError(`fleet lease ${sub}: ${d.reason}`);
  // An acquire refusal queues this repo as a waiter (or says it could not): the caller needs to know either way.
  const queue = d.queued === true ? ` This repo is now waiting for the slot (\`${cmd} lease wait --cancel\` withdraws it).`
    : d.queueFull ? ' NOT queued: the waiter list is full.' : '';
  return refused(d.reason + queue, { leaseCode: d.code, ...(d.queued !== undefined ? { queued: d.queued } : {}) });
}

const unreadableResult = (read, sub, cmd) => failed(
  read.state === 'newer-version'
    ? `the lease was written by a newer fleet (${read.reason}); update this checkout before \`${sub}\``
    : `the lease file is unreadable (${read.reason}); nothing was changed. After a person has looked at it: \`${cmd} lease release --force --reason "<why>"\` keeps a copy and starts fresh`,
  { leaseState: read.state },
);

/**
 * `fleet lease run [flags] -- <cmd> [args...]` (plan D7): take the slot (waiting in the queue when allowed), run the command with
 * its argv verbatim, release on every catchable exit, and exit with the COMMAND'S code. The lease's own outcomes use codes an
 * ordinary command rarely does, and each says so on stderr: not granted 75 (EX_TEMPFAIL), lease unusable 70 (EX_SOFTWARE),
 * timeout 124, command not startable 127. The command does NOT run after a refusal. Exit codes alone cannot say which
 * invocation did not run (the command may exit 75 itself), so `--outcome-file` records it.
 */
async function cmdRun(ctx, flags, positionals, ctxRepo) {
  const say = (m) => process.stderr.write(`fleet lease run: ${m}\n`);
  const outcome = reserveOutcome(flags); // first, so an argument error after it is still recorded in it
  let r;
  try { r = await leaseRun(ctx, flags, positionals, ctxRepo, say); } catch (e) {
    if (!outcome || !(e instanceof ArgvError)) throw e;
    if (publishOutcome(outcome, { ran: false, outcome: 'bad-request', code: 'bad-request', exitCode: 2 }, say)) throw e;
    // The record could not be published: 70, as for any did-not-run outcome nobody can read (a command may itself exit 2).
    say(e.message);
    return { ok: false, code: 'error', exitCode: 70, quiet: true, text: '' };
  }
  if (outcome) {
    const published = publishOutcome(outcome, {
      ran: r.ran === true, outcome: r.outcome, ...(r.leaseCode ? { code: r.leaseCode } : {}), exitCode: r.exitCode,
      // A nested run releases nothing of its own: `released: null`, never a success it did not have.
      ...(r.nested ? { nested: true, released: null } : r.ran === true ? { released: r.released === true } : {}),
      ...(r.treeStopFailed ? { treeStopFailed: r.treeStopFailed } : {}),
    }, say);
    // Not published and the command did not run: 70, so the caller is not left to read the exit as the command's own.
    if (!published && r.ran !== true) return { ...r, exitCode: 70, ok: false, code: 'error' };
  }
  return r;
}

/** The stderr line every did-not-run outcome ends with; a command's own exit never prints it. Human text: a script reads `--outcome-file`. */
export const DID_NOT_RUN = 'The command did NOT run.';

/** Flags that act on the lease: a nested run (inside the enclosing run's lease) says they do not apply, never drops them silently. */
const LEASE_ONLY_FLAGS = Object.freeze(['--kind', '--for', '--wait', '--end-turn', '--note', '--priority', '--ci']);

/**
 * `--outcome-file <path>`: the one channel that says which INVOCATION did or did not run its command (an exit code cannot: the
 * command may itself exit 75 or 70, or run a refused nested `lease run` whose stderr line it inherits).
 * The path is RESERVED before anything else, with an exclusive create of `{state: 'running', invocation}`: a path that already
 * exists (an earlier run's record, or a concurrent run holding it) is an argument error, and nothing is written or removed.
 * At the end the reservation is replaced, atomically, by `{state: 'done', ...}` - only while it is still this invocation's.
 * A reader takes only `state: 'done'`; `running` after the process exited, a missing or a malformed file is unknown.
 * @returns {{path: string, invocation: string} | null}
 */
function reserveOutcome(flags) {
  if (flags['--outcome-file'] === undefined) return null;
  const p = String(flags['--outcome-file']);
  if (!p.trim()) throw new ArgvError('fleet lease run: --outcome-file needs a path');
  const invocation = crypto.randomBytes(8).toString('hex');
  try { atomicWriteFileSync(p, `${JSON.stringify({ v: 1, state: 'running', invocation, pid: process.pid })}\n`, { exclusive: true }); } catch (e) {
    // EEXIST also comes from creating a parent directory that is a FILE: "already exists" only when the path itself does.
    if (e.code === 'EEXIST' && fs.existsSync(p)) throw new ArgvError(`fleet lease run: --outcome-file ${p} already exists; pass a fresh path for each run (the path is how a reader knows the outcome is this run's)`);
    throw new ArgvError(`fleet lease run: --outcome-file ${p} cannot be created (${e.code ?? e.message})`);
  }
  return { path: p, invocation };
}

/** Replace this invocation's reservation with its outcome; false (said on stderr) when it cannot, including a reservation that is no longer ours. */
function publishOutcome({ path: p, invocation }, record, say) {
  try {
    const cur = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (cur?.invocation !== invocation || cur?.state !== 'running') {
      say(`--outcome-file ${p} no longer holds this run's reservation; it was left as found, so a reader of it cannot learn this run's outcome`);
      return false;
    }
    atomicWriteFileSync(p, `${JSON.stringify({ v: 1, state: 'done', invocation, ...record })}\n`);
    return true;
  } catch (e) {
    say(`could not write --outcome-file ${p} (${e.code ?? e.message}); a reader of it will find no outcome (unknown)`);
    return false;
  }
}

async function leaseRun(ctx, flags, positionals, { dir, repo }, say) {
  if (flags['--json']) throw new ArgvError('fleet lease run: --json is not supported (the command owns stdout)');
  if (!(ctx.argv ?? []).includes('--')) throw new ArgvError('fleet lease run: put -- before the command: fleet lease run [flags] -- <cmd> [args...]');
  const [, cmd, ...args] = positionals;
  if (!cmd) throw new ArgvError('fleet lease run: nothing to run after --');
  const forMin = wholeNumber(flags, '--for');
  const waitMin = wholeNumber(flags, '--wait') ?? 0;
  const timeoutMin = wholeNumber(flags, '--timeout');
  if (waitMin > 720) throw new ArgvError('fleet lease run: --wait is at most 720 minutes');
  if (timeoutMin !== undefined && (timeoutMin < 1 || timeoutMin > 720)) throw new ArgvError('fleet lease run: --timeout must be from 1 to 720 minutes');
  // Plan fleet-lease-ci-running-marker D6: inside a job that declared CI running with a marker, a run that is not `--ci` would be
  // held back by its own job's marker until its wait ran out. Only a variable that names an EXISTING marker counts. It applies to a
  // run that ACQUIRES, so `runUnderLease` calls it after re-entry was decided (`beforeAcquire`): a nested run inside a live lease
  // inherits the marker variable too, acquires nothing, and `--ci` does not apply to it (LEASE_ONLY_FLAGS).
  const ownMarker = declaredCiMarker(ctx.env);
  const refuseOwnMarker = () => {
    if (ownMarker && flags['--ci'] !== true) throw new ArgvError(`fleet lease run: this job declared CI running on this host (${CI_MARKER_ENV}=${ownMarker}); pass --ci (with --wait) so its own marker does not hold this run back`);
  };
  const inheritedToken = ctx.env[LEASE_RUN_TOKEN_ENV] || undefined;
  const hostGate = hostGateOrArgv(ctx.env, 'fleet lease run');
  // FLEET_NOW pins the clock for tests; polling and the wait deadline still need time to pass, so it advances in real time from there.
  const t0 = ctx.now.getTime(); const r0 = Date.now();
  const res = await runUnderLease({
    dir, identity: { repoKey: repo.repoKey, holder: String(selfId(ctx, flags)) }, repo: repo.repo, kind: text(flags['--kind']), forMin,
    note: text(flags['--note']), waitMin, ceilingMin: timeoutMin, priority: text(flags['--priority']),
    // CI is DECLARED, never inferred: `CI`/`GITHUB_ACTIONS` are not read (plan fleet-lease-ci-cross-repo-holdback D1).
    ...(flags['--ci'] === true ? { ci: true } : {}),
    // A waiting runner stops when what launched it is gone (a killed train script): it would otherwise start the job for nobody.
    launcher: waitMin > 0 ? launcherWatch({ log: say }) : null, endTurn: flags['--end-turn'] === true, cmdName: ctx.cmd, log: say,
    pollMs: Number(ctx.env.FLEET_LEASE_POLL_MS) > 0 ? Number(ctx.env.FLEET_LEASE_POLL_MS) : undefined, // a test seam for the wait loop's interval only
    now: () => new Date(t0 + (Date.now() - r0)),
    // Sampled after the grant and before the job starts, so the reading is the load that was ALREADY running.
    onGranted: async () => { const warn = cpuSaturationLine(await machineCpu({ env: ctx.env }), { starting: true }); if (warn) say(warn); },
    inheritedToken, beforeAcquire: refuseOwnMarker, hostGate,
  }, ({ token, attach, signal, nested }) => {
    if (nested) {
      const ignored = LEASE_ONLY_FLAGS.filter((f) => flags[f] !== undefined);
      say(`running inside the lease this process tree already holds (the enclosing lease run acquires, renews and releases it)${ignored.length ? `; ${ignored.join(', ')} do not apply here` : ''}`);
    }
    // The command's tree inherits the token, so a `lease run` inside it runs within this lease instead of being refused.
    // A NESTED command stays in the enclosing run's process group (POSIX), so an enclosing stop reaches it at any depth; its own
    // --timeout and stop walk its process tree instead.
    return runChild({ cmd, args, env: { ...process.env, [LEASE_RUN_TOKEN_ENV]: token }, ownGroup: !nested, signal, timeoutMs: timeoutMin ? timeoutMin * 60_000 : undefined, onSpawn: attach });
  });

  return leaseRunResult(res, { say, cmd, timeoutMin, cmdName: ctx.cmd });
}

/**
 * The verb result for a finished `lease run`: its exit code, and the telemetry ORIGIN of a non-zero one.
 * `childExit: true` (recorded by telemetry as a boolean) marks the exit as the WRAPPED command's own — its
 * tests failed, it timed out, it died by a signal — so the fleet error rule can tell it from a fault of the
 * wrapper itself (a lease error, a command that cannot start, a stop signal, a release that did not land,
 * a process-tree stop that failed).
 * A refused acquire is `refused`, not an error; the exit stays 75 so a caller's `$?` is unchanged.
 */
export function leaseRunResult(res, { say = () => {}, cmd, timeoutMin, cmdName = 'fleet' } = {}) {
  const done = (exitCode, extra = {}) => ({ ok: exitCode === 0, code: exitCode === 0 ? 'ok' : 'error', exitCode, quiet: true, text: '', ...extra });
  if (!res.ran) {
    if (res.outcome === 'bad-request') throw new ArgvError(`fleet lease run: ${res.reason}`);
    if (res.outcome === 'not-granted' && res.code === 'stopped') {
      say(`stopped by ${res.signalled} while waiting for the slot; it left the queue. ${DID_NOT_RUN}`);
      return { ...done(exitCodeForSignal(res.signalled)), code: 'refused', ran: false, outcome: res.outcome, leaseCode: res.code };
    }
    if (res.outcome === 'not-granted' && res.code === 'orphaned') {
      say(`${res.reason}; it left the queue. ${DID_NOT_RUN}`);
      return { ...done(75), code: 'refused', ran: false, outcome: res.outcome, leaseCode: res.code };
    }
    if (res.outcome === 'not-granted') {
      const queue = res.queued ? ` This repo is now waiting for the slot (\`${cmdName} lease wait --cancel\` withdraws it).` : ' Not queued.';
      say(`REFUSED (${res.code}): ${res.reason}${queue} ${DID_NOT_RUN}`);
      return { ...done(75), code: 'refused', ran: false, outcome: res.outcome, leaseCode: res.code };
    }
    say(`${res.reason}. ${DID_NOT_RUN}`);
    return done(70, { ran: false, outcome: res.outcome });
  }
  const o = res.result;
  // Inside an enclosing run's lease there is nothing of ours to release: that is not a failed release.
  const released = res.nested === true || res.released?.ok === true;
  const kept = res.released?.kept === true; // held on purpose after a failed stop
  const slotWord = res.nested ? ' (the enclosing lease run owns the slot)' : released ? ' and the slot released' : kept ? ' and the slot is kept held (see above)' : ' but the slot could NOT be released (see above)';
  const stopFailed = o.stopFailed?.length ? o.stopFailed : null;
  // c729: a stop that FAILED leaves the tree possibly running - say so, never a quiet "stopped". The slot is not released then.
  if (stopFailed) say(`WARNING: stopping the command's process tree FAILED (${stopFailed.join('; ')}). ${o.abandoned ? 'The command was ABANDONED still running. ' : ''}It may still be running on this machine and ${res.nested ? 'the enclosing lease run still holds the slot' : kept ? 'the slot is kept held until its lease expires' : released ? 'the slot was already released' : 'the slot could not be released either'}: check for stray processes before starting heavy work.`);
  let exitCode;
  let child = false;
  if (o.spawnError) { say(describeSpawnFailure({ cmd, spawnError: o.spawnError, target: o.target, cwd: process.cwd() })); exitCode = 127; }
  else if (res.signalled) { say(`stopped by ${res.signalled}; ${stopFailed ? "the command's process tree was NOT confirmed stopped (see WARNING above)" : "the command's process tree was stopped"}${slotWord}`); exitCode = exitCodeForSignal(res.signalled); }
  else if (o.timedOut) { say(`the command ran past --timeout ${timeoutMin} minute(s) and ${stopFailed ? 'a stop was requested but NOT confirmed (see WARNING above)' : 'was stopped'}`); exitCode = 124; child = true; }
  else if (o.signal) { exitCode = exitCodeForSignal(o.signal); child = true; }
  else { exitCode = o.code ?? 1; child = true; }
  // A command that could not start did not run: the job ran, the command did not.
  const extra = { released, ran: !o.spawnError, outcome: o.spawnError ? 'not-started' : 'ran', ...(res.nested ? { nested: true } : {}), ...(stopFailed ? { treeStopFailed: stopFailed } : {}) };
  // A release that did not land, or a tree stop that failed, is the wrapper's own failure: recorded as a fleet
  // error WHATEVER the child did. The exit stays the child's, so a caller's `$?` still reports the job (stderr
  // already said what to do by hand); only the event's outcome changes.
  if (!released || stopFailed) return { ...done(exitCode, extra), ok: false, code: 'error' };
  return done(exitCode, { ...(exitCode !== 0 && child ? { childExit: true } : {}), ...extra });
}

/**
 * `lease status`'s host gate: what a fresh grant would see now (plan fleet-lease-host-load-aware §2.2), from the ONE shared
 * measurement (`measureAndAssess`, report 60e2ca53) so its CPU figure and verdict are the gate `check`'s. Never throws.
 * @returns {Promise<{line: string, assessment: object|null, load: object|null}>} assessment null = gate OFF or not measured
 */
async function hostStatus(env) {
  try {
    if (hostGateDisabled(env)) return { line: 'host load: gate OFF (FLEET_HOST_LOAD=off) - fresh heavy grants are not held back for host load', assessment: null, load: null, off: true };
    // No FLEET_CPU_BUSY_PCT overlay here (audit R1 H3): the pin shapes only the machine-CPU DISPLAY; a grant never sees it.
    const { load, assessment: a, window } = await measureAndAssess({ env });
    const what = { busy: 'BUSY - fresh heavy grants wait', ok: 'ok', unmeasured: 'UNMEASURED - not held back' }[a.verdict];
    return { line: `host load: ${what} (${a.text}; ${window})`, assessment: a, load };
  } catch (e) {
    // An unusable host-load variable refuses a fresh grant (acquire reads it as BUSY), so the verdict says no too (audit R1 H2).
    if (e instanceof HostLoadConfigError) return { line: `host load: BUSY - fresh heavy grants wait (the host-load configuration is unusable: ${e.message})`, assessment: { verdict: 'busy', reasons: [`the host-load configuration is unusable (${e.message})`], text: e.message }, load: null };
    return { line: `host load: not measured (${e.message})`, assessment: { verdict: 'unmeasured', reasons: [], text: e.message }, load: null };
  }
}

/** Is this acquire the live holder renewing with its own token? (A peek: the transaction still decides.) */
function liveRenewal(dir, repo, flags, ctx) {
  const token = text(flags['--token']);
  if (token === undefined) return false;
  const read = readLease(dir);
  const holder = String(selfId(ctx, flags));
  return [read.lease?.heavy, read.lease?.heavy2].some((h) => h && h.token === token && h.repoKey === repo.repoKey && h.holder === holder && ctx.now.getTime() < Date.parse(h.expiresAt));
}

/** The host gate from `env`, with an unusable host-load variable reported as the argument error it is. */
function hostGateOrArgv(env, what) {
  try { return hostGateFromEnv(env); } catch (e) { if (e instanceof HostLoadConfigError) throw new ArgvError(`${what}: ${e.message}`); throw e; }
}

/** `fleet lease <sub> [flags]`. */
export function cmdLease(ctx, flags, positionals) {
  const sub = positionals[0];
  if (sub !== 'run' && positionals.length !== 1) throw new ArgvError(`fleet lease: pass exactly one sub-command of ${SUBS.join(', ')} (got ${positionals.map((p) => JSON.stringify(p)).join(' ') || 'none'})`);
  if (!SUBS.includes(sub)) throw new ArgvError(`fleet lease: pass one sub-command of ${SUBS.join(', ')} (got ${JSON.stringify(sub)})`);
  checkFlags(sub, flags);
  let dir;
  try { dir = machineDir(ctx.env); } catch (e) { if (e instanceof LeaseConfigError) return failed(e.message); throw e; }
  const repo = repoIdentity(ctx.cwd);
  if (!repo) return failed('could not identify this repository (git did not answer); the lease needs a repo to attribute to');
  const baseProbe = defaultProbe();
  // Every sub-command that writes the lease settles with the same-host CI markers on its probe, so a held-back head never lapses
  // and a fresh grant sees them (plan fleet-lease-ci-running-marker D4/D5). `status` and `log` read with the base probe:
  // reading never reclaims, and their marker lines come from `readCiMarkers` directly.
  const probe = ['status', 'log'].includes(sub) ? baseProbe
    : withCiMarkers(baseProbe, dir, { onUnmeasured: (why) => process.stderr.write(`fleet lease: same-host CI markers not read (${why}); nothing is held back for them\n`) });

  if (sub === 'run') return cmdRun(ctx, flags, positionals, { dir, repo });

  // A one-shot acquire measures the host first, outside the transaction, and decides with the assessment on its probe (plan
  // fleet-lease-host-load-aware §2.2). Every acquire, --token or not: only the decision knows whether it is a renewal (which
  // ignores host load) or a fresh grant (code audit R1 H1). The decision's clock moves on by the whole seconds the measurement took (M3; whole seconds keep a pinned test clock exact).
  // A LIVE holder renewing with its token is decided at once, never after a sample (code audit R6 H1): a renewal ignores host load,
  // and sampling first could push a renewal that is about to expire past its expiry. Peeked outside the lock, so the transaction
  // still decides; the race is benign (a renewal is never refused for host load, whoever holds the slot by then).
  if (sub === 'acquire' && !ctx.hostMeasured && liveRenewal(dir, repo, flags, ctx)) return cmdLease({ ...ctx, hostMeasured: true, host: null }, flags, positionals);
  if (sub === 'acquire' && !ctx.hostMeasured) {
    const say = (l) => process.stderr.write(`fleet lease acquire: ${l}
`);
    const t0 = Date.now();
    // An unusable host-load variable must not stop a live holder's RENEWAL (which ignores host load), so it is not an argument
    // error here: it reads as BUSY, which refuses only a fresh grant, naming the variable (code audit R5 H1).
    let gate;
    try { gate = hostGateFromEnv(ctx.env); } catch (e) {
      if (!(e instanceof HostLoadConfigError)) throw e;
      return cmdLease({ ...ctx, hostMeasured: true, host: { verdict: 'busy', reasons: [`the host-load configuration is unusable (${e.message})`], text: e.message } }, flags, positionals);
    }
    return hostAssessmentFor(gate, { log: say }).then((host) => cmdLease({ ...ctx, now: new Date(ctx.now.getTime() + Math.floor((Date.now() - t0) / 1000) * 1000), hostMeasured: true, host }, flags, positionals));
  }

  if (sub === 'log') {
    const read = readLease(dir);
    const s = summarise(read, ctx.now, probe);
    if (!s.measured) return failed(`machine lease (${dir}):\n  UNMEASURED: ${s.reason}`, { sub, dir, lease: s });
    const limit = wholeNumber(flags, '--limit') ?? 50;
    if (limit < 1) throw new ArgvError('fleet lease log: --limit must be at least 1');
    return ok({ sub, dir, journal: s.journal.slice(-limit), measure: measureSlotWaits(s.journal, ctx.now), text: renderLog(s.journal, { limit }).join('\n') });
  }

  // The host is measured FIRST (it takes the whole sample window), then the lease and the CI markers are read with a clock moved
  // on by that time, so the verdict never rests on a slot read from before the wait (audit R1 H1/M1). Whole seconds, like acquire.
  if (sub === 'status' && !ctx.hostMeasured) {
    const t0 = Date.now();
    return hostStatus(ctx.env).then(async (host) => {
      // EVERY slow measurement happens here, before the lease is read (audit R2 H1/H2): the display CPU too, which falls back to
      // its own sampler when the gate is off or could not measure CPU. FLEET_CPU_BUSY_PCT pins the display only, never the verdict.
      const cpu = pinnedCpu(ctx.env) ?? (host.load?.cpu?.measured ? host.load.cpu : await machineCpu({ env: ctx.env }));
      return cmdLease({ ...ctx, now: new Date(ctx.now.getTime() + Math.floor((Date.now() - t0) / 1000) * 1000), hostMeasured: true, hostReading: host, cpuReading: cpu }, flags, positionals);
    });
  }

  if (sub === 'status') {
    const host = ctx.hostReading;
    const read = readLease(dir);
    const s = summarise(read, ctx.now, probe);
    // An unreadable or newer-version lease was not measured: a script reading the exit code must not take that for "free".
    if (!s.measured) return failed(renderStatus(s, { dir, now: ctx.now, repoKey: repo.repoKey, cmd: ctx.cmd }).join('\n'), { sub, dir, lease: s });
    // holderTree samples a HELD slot's process tree after this read; a held slot already says no, so a release during it can only make this conservative.
    const second = s.holder2 ? holderTree({ ...s, holder: s.holder2, heavy: s.heavy2 }, probe, ctx.env) : Promise.resolve(null);
    // A dry run of the real decision (nothing is written): may THIS repo start a run beside the ones going?
    // Also with the count back at one: a run still in the second slot, or a woken reclaimed one, keeps counting.
    const slots = s.heavySlots === 2 || s.holder2 || s.dormant.length
      ? decideAcquire(read.lease, { identity: { repoKey: repo.repoKey, holder: '-status' }, repo: repo.repo, kind: 'gate', forMin: 30 }, ctx.now, host.off ? probe : withHost(probe, host.assessment, ctx.now))
      : null;
    return Promise.all([holderTree(s, probe, ctx.env), second]).then(([tree, tree2]) => {
      const cpu = ctx.cpuReading; // measured before the lease was read (above)
      const ciMarkers = readCiMarkers(dir, ctx.now, baseProbe);
      const lines = [...renderStatus(s, { dir, now: ctx.now, repoKey: repo.repoKey, cmd: ctx.cmd, tree, tree2, slot2: slot2Limits(ctx.env) }), ...ciMarkerLines(ciMarkers)];
      // The lease sees only leased work: whole-machine CPU is what shows load that took no lease (item 6).
      const warn = cpuSaturationLine(cpu, { slotFree: s.heavy.state === 'free', holder: s.holder?.holder ?? null });
      lines.push(cpu.measured ? `machine CPU: ${cpu.busyPct}% busy across ${cpu.cores} cores${cpu.sampleMs ? ` (sampled over ${cpu.sampleMs} ms)` : ''}` : `machine CPU: not measured (${cpu.reason})`);
      if (warn) lines.push(warn);
      lines.push(host.line);
      const verdict = heavyStartVerdict({ slot: { state: s.heavy.state, holder: s.holder?.holder ?? null }, ciMarkers, host: host.off ? null : host.assessment, waiters: s.waiters.filter((w) => w.repoKey !== repo.repoKey), thisRepo: repo.repo, slots: slots && { ok: slots.ok, slot: slots.slot, reason: slots.reason } });
      lines.push(verdict.line);
      return ok({ sub, dir, lease: s, cpu, verdict, ...(tree ? { tree } : {}), ...(tree2 ? { tree2 } : {}), text: lines.join('\n') });
    });
  }

  // `peak` is machine-wide config and attributes nothing to a session, so it needs no session identity (and takes no --id).
  const identity = { repoKey: repo.repoKey, holder: sub === 'peak' || sub === 'slots' ? '-' : String(selfId(ctx, flags)) };
  const base = { identity, repo: repo.repo };
  let decide;
  let describe;
  let forced = false;

  switch (sub) {
    case 'acquire': {
      const req = {
        ...base, kind: text(flags['--kind']), forMin: wholeNumber(flags, '--for'), pid: wholeNumber(flags, '--pid'),
        token: text(flags['--token']), note: text(flags['--note']),
      };
      decide = (lease) => decideAcquire(lease, req, ctx.now, withHost(probe, ctx.host, ctx.now));
      describe = (d) => {
        const h = d.heavy;
        const warn = [];
        if (['gate', 'test'].includes(h.kind) && peakState(d.lease.peakHours, ctx.now).now) warn.push('WARNING: this is a peak-cost hour (see `lease status`); the slot was granted anyway');
        const verb = d.renewed ? 'renewed' : d.rotated ? 'extended with a NEW token' : 'granted';
        const which = d.slot === 'heavy2' ? 'second heavy slot' : 'heavy slot';
        return {
          heavy: h, token: h.token, renewed: d.renewed, rotated: d.rotated, warnings: warn, ...(d.capped ? { capped: d.capped } : {}),
          text: [
            `OK: ${which} ${verb} to ${h.holder} (${h.repo}) for ${h.kind} until ${hhmm(new Date(h.expiresAt))}`,
            `token: ${h.token}  (pass --token ${h.token} to attach/release/renew so a stale call is refused)`,
            ...(d.event ? [`taken over: ${d.event.reason}`] : []),
            ...(d.capped ? [`CAPPED: granted ${d.capped.grantedMin} of the requested ${d.capped.requestedMin} minutes - the turn ends at ${hhmm(new Date(d.capped.turnEndsAt))} and ${d.capped.waiting} is waiting; ask again in your next turn`] : []),
            ...(h.pid === undefined ? [`no pid recorded: once the job starts, \`${ctx.cmd} lease attach --pid <n>\` lets a later session verify it stopped`] : []),
            ...warn,
          ].join('\n'),
        };
      };
      break;
    }
    case 'attach': {
      const req = { identity, pid: wholeNumber(flags, '--pid'), token: text(flags['--token']) };
      if (req.pid === undefined) throw new ArgvError('fleet lease attach: --pid <n> is required');
      decide = (lease) => decideAttach(lease, req, ctx.now, probe);
      describe = (d) => ({ heavy: d.heavy, text: `OK: pid ${d.heavy.pid} recorded for the slot of ${d.heavy.holder} (${d.heavy.repo}), scope ${d.heavy.scope}` });
      break;
    }
    case 'release': {
      forced = flags['--force'] === true;
      const req = { ...base, token: text(flags['--token']), force: forced, reason: text(flags['--reason']), endTurn: flags['--end-turn'] === true };
      if (forced && req.endTurn) throw new ArgvError('fleet lease release: --end-turn is for the holder\'s own release, not --force');
      if (!forced && flags['--reason'] !== undefined) throw new ArgvError('fleet lease release: --reason is only for --force');
      if (!forced && flags['--dormant'] !== undefined) throw new ArgvError('fleet lease release: --dormant is only for --force');
      req.dormant = text(flags['--dormant']);
      decide = (lease) => decideRelease(lease, req, ctx.now, probe);
      describe = (d) => ({
        released: d.released, already: Boolean(d.already), ...(d.turnKept ? { turnKept: d.turnKept } : {}), ...(d.turnYielded ? { turnYielded: true } : {}),
        text: d.reclaimed ? `OK: the reclaimed run of ${d.released.holder} (${d.released.repo}) is released${d.event ? `\nrecorded: ${d.event.reason}` : ''}` : d.already ? `OK: the heavy slot was already free${d.turnYielded ? '; this repo\'s turn was yielded' : ''}${d.turnKept ? `\n${turnKeptText(d.turnKept, repo.repo, ctx.cmd)}` : ''}` : `OK: heavy slot released (was ${d.released.holder} (${d.released.repo}) for ${d.released.kind})${d.event ? `\nrecorded: ${d.event.reason}` : ''}${d.turnKept ? `\n${turnKeptText(d.turnKept, d.released.repo, ctx.cmd)}` : ''}`,
      });
      break;
    }
    case 'announce': {
      if (flags['--clear-window'] !== undefined) {
        for (const f of ['--kind', '--from', '--until', '--note']) if (flags[f] !== undefined) throw new ArgvError(`fleet lease announce: ${f} cannot be combined with --clear-window`);
        const req = { ...base, id: String(flags['--clear-window']) };
        decide = (lease) => decideClearWindow(lease, req, ctx.now, probe);
        describe = (d) => ({ window: d.window, text: `OK: window ${d.window.id} cleared${d.event ? ' (it belonged to another repo; recorded)' : ''}` });
        break;
      }
      if (flags['--kind'] === undefined || flags['--until'] === undefined) throw new ArgvError('fleet lease announce: --kind quiet|ci and --until <iso|+Nm> are required');
      const req = { ...base, kind: String(flags['--kind']), from: text(flags['--from']), until: String(flags['--until']), note: text(flags['--note']) };
      req.overHeld = flags['--over-held'] === true;
      req.overTurn = flags['--over-turn'] === true;
      decide = (lease) => decideAnnounce(lease, req, ctx.now, probe);
      describe = (d) => ({
        window: d.window,
        text: [
          `OK: ${d.window.kind} window ${d.window.id} for ${d.window.repo}, ${hhmm(new Date(d.window.from))} to ${hhmm(new Date(d.window.until))}`,
          ...(d.overHeld ? [`WARNING: recorded OVER the slot held by ${d.overHeld.holder} (${d.overHeld.repo}) until ${hhmm(new Date(d.overHeld.until))}; --over-held acknowledged`] : []),
          ...(d.overTurn ? [`WARNING: recorded OVER the turn of ${d.overTurn.repo}, which is waiting; --over-turn acknowledged`] : []),
        ].join('\n'),
      });
      break;
    }
    case 'grant': {
      if (flags['--window'] === undefined || flags['--until'] === undefined) throw new ArgvError('fleet lease grant: --window <id> and --until <iso|+Nm> are required (--from defaults to now, --to to anyone)');
      const req = { ...base, id: String(flags['--window']), from: flags['--from'] === undefined ? '+0m' : String(flags['--from']), until: String(flags['--until']), to: text(flags['--to']) };
      decide = (lease) => decideGrant(lease, req, ctx.now, probe);
      describe = (d) => ({
        window: d.window, gap: d.gap,
        text: `OK: gap ${hhmm(new Date(d.gap.from))} to ${hhmm(new Date(d.gap.until))} granted in window ${d.window.id} to ${d.gap.toRepo ?? 'anyone'}`,
      });
      break;
    }
    case 'turn': {
      const clear = flags['--clear'] === true;
      if (clear === (flags['--minutes'] !== undefined)) throw new ArgvError(`fleet lease turn: pass exactly one of --minutes <${LIMITS.minTurnMin}-${LIMITS.maxTurnMin}> or --clear`);
      const req = { clear, minutes: clear ? undefined : wholeNumber(flags, '--minutes') };
      decide = (lease) => decideTurnConfig(lease, req);
      describe = (d) => ({ turnMin: d.lease.turnMin ?? null, text: clear ? `OK: turn length restored to the default (${LIMITS.defaultTurnMin} minutes)` : `OK: turn length for this machine is ${req.minutes} minutes` });
      break;
    }
    case 'slots': {
      const clear = flags['--clear'] === true;
      if (clear === (flags['--count'] !== undefined)) throw new ArgvError('fleet lease slots: pass exactly one of --count <1|2> or --clear');
      const req = { clear, count: clear ? undefined : wholeNumber(flags, '--count') };
      decide = (lease) => decideSlotsConfig(lease, req);
      describe = (d) => ({
        heavySlots: d.lease.heavySlots ?? 1,
        text: req.count === 2 ? 'OK: two heavy slots (the second is load-admitted) and idle reclaim are ON for this machine; every checkout must already run this version'
          : 'OK: one heavy slot for this machine; a run already in the second slot finishes normally',
      });
      break;
    }
    case 'wait': {
      const req = { ...base, forMin: wholeNumber(flags, '--for'), note: text(flags['--note']), cancel: flags['--cancel'] === true };
      if (req.cancel && (req.forMin !== undefined || req.note !== undefined)) throw new ArgvError('fleet lease wait: --cancel cannot be combined with --for or --note');
      decide = (lease) => decideWait(lease, req, ctx.now, probe);
      describe = (d) => ({
        waiter: d.waiter, cancelled: d.cancelled,
        text: req.cancel ? (d.cancelled ? 'OK: this repo is no longer waiting for the slot' : 'OK: this repo was not waiting')
          : `OK: ${d.opened ? 'waiting' : 'already waiting'} since ${hhmm(new Date(d.waiter.since))} (${d.waiter.refusals} refusal${d.waiter.refusals === 1 ? '' : 's'}, wants ${d.waiter.forMin}m); \`${ctx.cmd} lease wait --cancel\` withdraws it`,
      });
      break;
    }
    case 'peak': {
      const clear = flags['--clear'] === true;
      if (clear === (flags['--hours'] !== undefined)) throw new ArgvError('fleet lease peak: pass exactly one of --hours "HH:MM-HH:MM[@days],..." (days default to mon-fri) or --clear');
      let peakHours = [];
      if (!clear) {
        const p = parsePeakHours(flags['--hours']);
        if (!p.ok) throw new ArgvError(`fleet lease peak: ${p.reason}`);
        peakHours = p.peakHours;
      }
      decide = (lease) => ({ ok: true, lease: { ...lease, peakHours }, peakHours });
      describe = (d) => ({ peakHours: d.peakHours, text: d.peakHours.length ? `OK: peak hours (machine-local): ${d.peakHours.map(formatPeakRange).join(', ')}` : 'OK: peak hours cleared' });
      break;
    }
    default: throw new ArgvError(`fleet lease: unhandled sub-command ${sub}`);
  }

  let tx;
  try {
    tx = transactLease(dir, (read) => {
    if (read.state === 'unreadable' && sub === 'release' && forced) {
      const by = `${identity.holder}@${repo.repo}`;
      const why = String(flags['--reason'] ?? '').trim();
      if (!why) return { value: { decision: { ok: false, code: 'bad-request', reason: '--force needs --reason' } } };
      const rec = recoverUnreadable(dir, read, { by, reason: why, now: ctx.now });
      return rec.ok ? { value: { recovered: rec }, write: rec.lease } : { value: { decision: rec } };
    }
    if (read.state === 'unreadable' || read.state === 'newer-version') return { value: { unreadable: read } };
    const d = decide(read.lease);
    // A refusal that carries a lease (a journal entry, a waiter, a settled expiry) is persisted; a bare one writes nothing.
    const write = d.ok ? d.lease : (d.lease && d.lease !== read.lease ? d.lease : undefined);
    return { value: { decision: d }, ...(write ? { write } : {}) };
    });
  } catch (e) {
    return failed(`could not use the lease directory ${dir} (${e.code ?? ''} ${e.message}); nothing was changed`);
  }
  if (!tx.ok) return failed('could not acquire the lease lock (contention) — nothing was changed; retry');
  const v = tx.value;
  if (v.unreadable) return unreadableResult(v.unreadable, sub, ctx.cmd);
  if (v.recovered) {
    return ok({ sub, recovered: true, copy: path.basename(v.recovered.aside), text: `OK: the unreadable lease was copied to ${path.basename(v.recovered.aside)} and replaced with a fresh one` });
  }
  if (!v.decision.ok) return fromDecision(v.decision, sub, ctx.cmd);
  const out = describe(v.decision);
  return ok({ sub, ...out });
}

/**
 * The FYI lines `fleet next` appends, plus the structured view for `--json`. Never throws: a lease that cannot be
 * read is `unmeasured` with its reason, never a missing line.
 * @returns {{lines: string[], lease: object}}
 */
export function leaseForNext(ctx) {
  try {
    const dir = machineDir(ctx.env);
    const read = readLease(dir);
    const repo = repoIdentity(ctx.cwd);
    const probe = defaultProbe();
    return {
      lines: nextLines(read, ctx.now, { cmd: ctx.cmd, repoKey: repo?.repoKey, probe }),
      lease: (({ events, journal, ...rest }) => rest)(summarise(read, ctx.now, probe)),
    };
  } catch (e) {
    const reason = e instanceof LeaseConfigError ? e.message : `could not read it (${e.message})`;
    return {
      lines: [`FYI for the user/coordinator, not an action for this session: machine lease unmeasured (${reason})`],
      lease: { state: 'unreadable', measured: false, reason },
    };
  }
}

/** The checkpoint footer's lease line: ONLY a stuck slot (`stuckLines`); silent otherwise and on any error (a footer never fails a verb). */
export function leaseStuckFooter(ctx) {
  try {
    const read = readLease(machineDir(ctx.env));
    return stuckLines(summarise(read, ctx.now, defaultProbe()), { cmd: ctx.cmd });
  } catch { return []; }
}

/**
 * `lease status`'s view of the holder's process tree, sampled live over `FLEET_LEASE_SAMPLE_MS` (default 5000; 0 skips it).
 * Only a held or expired slot with a pid recorded in THIS process scope is sampled: another scope's pid names some other
 * machine's (or WSL's) process. null = not sampled (nothing printed).
 */
export async function holderTree(s, probe, env = process.env, { sample = sampleTree } = {}) {
  const h = s.holder;
  if (!h || s.heavy.state === 'free' || h.pid === undefined || h.scope !== probe.scope) return null;
  const raw = env.FLEET_LEASE_SAMPLE_MS;
  const sampleMs = raw === undefined ? 5_000 : Number(raw);
  if (!Number.isFinite(sampleMs) || sampleMs <= 0) return null;
  try { return await sample(h.pid, { sampleMs }); } catch (e) { return { measured: false, reason: e.message }; }
}
