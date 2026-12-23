/**
 * @fileoverview The child process of `fleet lease run -- <cmd>`: spawn it with the caller's argv VERBATIM (`shell: false`, nothing
 * interpolated), stop it as a process TREE, and report how it ended (plan docs/plans/fleet-lease-turns-and-journal.md D7, audit
 * R1 H1). A `git push` starts a pre-push hook that starts npm and test workers; killing the launcher alone leaves them running,
 * so a stop that only signals the first pid would release the lease while heavy work continues.
 *
 *  - POSIX: the child is spawned `detached` (its own process group) and every stop signals the GROUP (`kill(-pid, ...)`).
 *  - Windows: a stop runs `taskkill /PID <pid> /T /F` at once. There is no graceful stop for a console tree (a plain `taskkill` only
 *    asks windows to close, and `child.kill()` is TerminateProcess anyway), and it matters that the tree dies WHILE THE ROOT IS
 *    ALIVE: `/T` finds descendants through their parent pid, so once the root has exited they are orphans no later call can reach
 *    (audit R2 H1/H2). So the tree is forced in one call, never "asked, then forced after the grace".
 *
 * Stated limits: a descendant that leaves the group on purpose (`setsid`, a daemon) is not stopped; a root that exits normally
 * while descendants keep running is a command that said it was done.
 *
 * @module scripts/lib/fleet/lease-spawn
 */
import * as cp from '../child-process.mjs';

import { describeSpawnFailure, resolveSpawnTarget } from '../spawn-target.mjs';
import { readProcessTable, treeOf } from './lease-cpu.mjs';

// Moved to scripts/lib/spawn-target.mjs (shared-lib); re-exported so every existing importer is unchanged.
export { describeSpawnFailure, resolveSpawnTarget };

/** How far apart two reads' start times of ONE process may be on POSIX (derived from elapsed time). */
const START_TOLERANCE_MS = 3_000;

/** taskkill's "the process was not found" status: the tree is already gone, which is the goal. */
const TASKKILL_NOT_FOUND = 128;

/** Reads of the process table one POSIX tree stop may take, and the time after which a bad one is not repeated. */
const TABLE_READS = 3;
const TABLE_RETRY_MS = 5_000;

/**
 * Stop the process tree rooted at `pid`. Never throws, and never pretends: a process that is already gone is the goal (ok), but a
 * kill that FAILED is returned as `{ok: false, why}` so a caller can say the tree may still be running (c729: this used to swallow
 * every failure, so a surviving tree burned the shared machine while the slot was released over it and nobody was told).
 *
 *  - Windows: `taskkill` exit 0 = stopped, 128 = not found (gone); any other status, a spawn failure or a signal is a failure.
 *  - POSIX: `kill(-pid)` then `kill(pid)`; ESRCH (no such process) is gone, anything else (EPERM, ...) is a failure.
 *  - POSIX with `tree: true` (a root that is NOT a group leader: a nested `lease run`'s command, which stays in the enclosing run's
 *    group): every descendant the process table shows, deepest first, then the root - like `taskkill /T`. Each pid found is added to
 *    `known`, so a later (forced) call still reaches descendants that a root which has since exited can no longer name. An unreadable
 *    table signals what is known and says so: never a quiet ok.
 * @returns {{ok: true} | {ok: false, why: string}}
 */
export function stopTree(pid, { force = false, tree = false, known = new Map(), rootAlive = true, readTable = readProcessTable, now = Date.now, platform = process.platform, kill = process.kill.bind(process), spawnSync = cp.spawnSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: true };
  if (tree && platform !== 'win32') return stopTreeByTable(pid, { force, known, rootAlive, readTable, now, kill });
  if (platform === 'win32') {
    // `force` is irrelevant here by design: the first call already forces the whole tree (see the header).
    let r;
    try { r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, encoding: 'utf8' }); } catch (e) { return { ok: false, why: `taskkill could not run (${e?.message ?? e})` }; }
    if (!r || r.error) return { ok: false, why: `taskkill could not run (${r?.error?.message ?? 'no result'})` };
    if (r.status === 0 || r.status === TASKKILL_NOT_FOUND) return { ok: true };
    const detail = String(r.stderr ?? '').trim().split('\n')[0].trim();
    return { ok: false, why: `taskkill /PID ${pid} /T /F exited ${r.status ?? `on signal ${r.signal}`}${detail ? `: ${detail}` : ''}` };
  }
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  let groupErr = null;
  try { kill(-pid, sig); return { ok: true }; } catch (e) { groupErr = e; }
  try { kill(pid, sig); } catch (e) {
    if (e?.code === 'ESRCH') return groupErr?.code === 'ESRCH' ? { ok: true } : { ok: false, why: `${sig} to process group ${pid} failed (${groupErr?.code ?? groupErr?.message}) and the root is gone, so its descendants may be orphans` };
    return { ok: false, why: `${sig} to ${pid} failed (${e?.code ?? e?.message})` };
  }
  // The root was signalled but the GROUP was not (it exists but may not be signalled, e.g. EPERM): descendants are not covered.
  return groupErr?.code === 'ESRCH' ? { ok: true } : { ok: false, why: `${sig} reached the root (${pid}) but not its process group (${groupErr?.code ?? groupErr?.message}), so descendants may still be running` };
}

/**
 * `stopTree`'s POSIX tree walk. `known` maps every pid found so far to its start time, so a pid is only ever signalled while the
 * table shows the SAME process (a reused pid has another start time and is dropped, never killed). Each call extends the set from
 * the root AND from every known process still alive, so a descendant started by a surviving descendant is found too; deepest first,
 * the root last. Stated limit: a process whose parent has already exited (re-parented: a SIGTERM handler that spawns and exits, a
 * daemon) cannot be found from the tree - that needs an OS container, as `taskkill /T` has the same limit.
 * A live root is the only way to its descendants: once it is signalled and exits they are re-parented and no later read finds them.
 * So a read that fails, or that does not show a live root, is repeated BEFORE anything is signalled (one bad read on a loaded CI
 * runner is the likely cause of the worker that outlived its stop on 2026-12-23).
 * The root's pid is only used while `rootAlive` (the caller has not reaped it, so the pid cannot have been reused). An unreadable
 * table fails closed: nothing remembered is signalled unverified, only a live root, and the result says so.
 */
function stopTreeByTable(pid, { force, known, rootAlive, readTable, now, kill }) {
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  const showsTree = (t) => t !== null && (!rootAlive || t.some((r) => r.pid === pid));
  const startedAt = now();
  let rows = null;
  for (let i = 0; i < TABLE_READS && !showsTree(rows); i++) {
    if (i > 0 && now() - startedAt >= TABLE_RETRY_MS) break;
    let read = null;
    try { read = readTable() ?? null; } catch { /* unreadable: what earlier reads showed still counts */ }
    // Incomplete reads add up (newest row per pid), so what one of them showed is never lost to the next; a complete one stands alone.
    if (read) rows = showsTree(read) ? read : [...new Map([...(rows ?? []), ...read].map((r) => [r.pid, r])).values()];
  }
  const startOf = new Map((rows ?? []).map((r) => [r.pid, r.startedAt ?? null]));
  // A tolerance, not equality: `ps` gives elapsed time, so a start is the read clock minus it and wobbles between reads (as in launcherWatch).
  const near = (a, b) => !Number.isFinite(Date.parse(a)) || !Number.isFinite(Date.parse(b)) || Math.abs(Date.parse(a) - Date.parse(b)) <= START_TOLERANCE_MS;
  const same = (p, at) => !rows || (startOf.has(p) && (at === null || startOf.get(p) === null || near(startOf.get(p), at)));
  if (rows) {
    for (const [p, at] of [...known]) if (!same(p, at)) known.delete(p); // exited, or the pid now names another process
    for (const from of [...(rootAlive ? [pid] : []), ...known.keys()]) {
      for (const r of [...(treeOf(rows, from) ?? [])].reverse()) if (r.pid !== pid && !known.has(r.pid)) known.set(r.pid, r.startedAt ?? null);
    }
  }
  const targets = rows ? [...known.keys()] : []; // deepest first: each walk is added leaves-up; unverifiable: none
  if (rootAlive) targets.push(pid);
  const failed = [];
  for (const p of targets) {
    try { kill(p, sig); } catch (e) { if (e?.code !== 'ESRCH') failed.push(`${p} (${e?.code ?? e?.message})`); }
  }
  if (failed.length) return { ok: false, why: `${sig} failed for ${failed.join(', ')}` };
  if (!rows) return { ok: false, why: `the process table could not be read, so ${rootAlive ? `only the root (${pid}) was signalled` : 'nothing could be signalled safely'}; its descendants may still be running` };
  if (!showsTree(rows)) return { ok: false, why: `the process table did not show the live root (${pid}), so its tree could not be walked; workers started since may still be running` };
  return { ok: true };
}

/**
 * Run `cmd args...` to completion, stopping its whole tree when `signal` aborts or `timeoutMs` passes. `env` is the child's whole
 * environment (omitted: it inherits this process's), so a caller hands the child a value without mutating `process.env`; `cwd`
 * likewise (omitted: this process's), so a caller never has to `chdir` the whole process around an await.
 * `ownGroup: false` (POSIX) keeps the child in THIS process's group, and its stops walk its process tree instead of signalling a
 * group: a nested `lease run`'s command must stay where every enclosing run's group stop reaches it, at any depth, while its own
 * `--timeout` still reaches its own descendants.
 * `stopFailed` is present (and non-empty) only when a stop request FAILED: the tree may still be running, whatever the root did next.
 * If the FORCED stop also failed and the root still has not closed `abandonMs` later, the child is ABANDONED: the result is delivered with
 * `abandoned: true` (code and signal null) instead of waiting on a process the caller was told it could not stop. A caller that sees
 * `abandoned` knows the tree is still running; nothing here claims it was terminated.
 * @returns {Promise<{code: number|null, signal: string|null, timedOut: boolean, stopped: boolean, spawnError?: string, stopFailed?: string[], abandoned?: boolean}>}
 */
export function runChild({ cmd, args = [], env, cwd, ownGroup = true, signal, timeoutMs, graceMs = 10_000, abandonMs = 5_000, onSpawn, spawn = cp.spawn, stop = stopTree, platform = process.platform, execPath, exists, stdio = 'inherit' }) {
  return new Promise((resolve) => {
    let child;
    const target = resolveSpawnTarget({ cmd, args, platform, ...(execPath ? { execPath } : {}), ...(exists ? { exists } : {}) });
    try {
      child = spawn(target.cmd, target.args, { stdio, shell: false, detached: ownGroup && platform !== 'win32', windowsHide: true, ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) });
    } catch (e) { resolve({ code: null, signal: null, timedOut: false, stopped: false, spawnError: e.message, target }); return; }
    let stopped = false; let timedOut = false; let graceTimer = null; let timeoutTimer = null; let abandonTimer = null; let settled = false;
    const stopFailed = [];
    // An injected `stop` that returns nothing (the old contract) is read as ok: only an explicit {ok: false} is a failure.
    const known = new Map(); // ownGroup false: pid -> start time of every descendant found so far, re-verified by every later stop
    let exited = false; // reaped: from here the root's pid may name another process
    const attempt = (opts) => { const r = stop(child.pid, ownGroup ? opts : { ...opts, tree: true, known, rootAlive: !exited }); if (r && r.ok === false) stopFailed.push(`${opts.force ? 'force' : 'first'} stop: ${r.why}`); };
    const onAbort = () => stopNow();
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer); clearTimeout(timeoutTimer); clearTimeout(abandonTimer);
      signal?.removeEventListener('abort', onAbort); // a caller-owned controller aborted LATER must not reach a finished child
      resolve({ timedOut, stopped, target, ...r, ...(stopFailed.length > 0 ? { stopFailed: [...stopFailed] } : {}) });
    };
    // An abandoned child must not keep THIS process alive (a detached child is still referenced) nor leave parent-owned pipes open.
    function release() {
      try { child.unref?.(); for (const s of [child.stdin, child.stdout, child.stderr]) s?.destroy?.(); } catch { /* best effort: the result is delivered either way */ }
    }
    function stopNow() {
      if (stopped || settled) return;
      stopped = true;
      const force = () => {
        const before = stopFailed.length;
        attempt({ force: true });
        // The forced stop FAILED too: waiting for `close` could be forever. Give the root a last chance to go, then report.
        if (stopFailed.length > before) abandonTimer = setTimeout(() => { release(); finish({ code: null, signal: null, abandoned: true }); }, abandonMs);
      };
      attempt({ force: false });
      graceTimer = setTimeout(force, graceMs);
    }
    child.once('error', (e) => finish({ code: null, signal: null, spawnError: e.message }));
    child.once('exit', () => { exited = true; });
    child.once('spawn', () => { try { onSpawn?.(child.pid); } catch { /* attaching is best effort */ } });
    child.once('close', (code, sig) => {
      // After a deliberate stop on POSIX, sweep the group once more so a descendant that ignored SIGTERM cannot outlive the release
      // (the group outlives its leader). On Windows the tree is already gone or unreachable: the root's pid no longer names it.
      // Without a group of its own the sweep reaches the descendants the earlier stops found (the root no longer names them).
      if (stopped && platform !== 'win32' && Number.isInteger(child.pid)) attempt({ force: true });
      finish({ code, signal: sig });
    });
    if (signal) {
      if (signal.aborted) stopNow(); else signal.addEventListener('abort', onAbort, { once: true });
    }
    if (timeoutMs > 0) timeoutTimer = setTimeout(() => { timedOut = true; stopNow(); }, timeoutMs);
  });
}
