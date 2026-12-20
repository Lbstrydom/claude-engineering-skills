/**
 * @fileoverview How loaded is the WHOLE host, measured, and is it too loaded to start heavy work (plan
 * docs/plans/fleet-lease-host-load-aware.md). The machine lease sees only its own slot table; on 2026-12-05 it read FREE at
 * 100% CPU while CI runner jobs and sessions that never took the lease saturated the box and commit ran out (Win32 1455).
 *
 * Two signals, each chosen by measurement on that box (plan §1):
 *  - CPU: the KERNEL busy share over a short window, from `os.cpus()`. Validated against controls with known load: it moved
 *    +25.5/+28.4 for 8 long-lived busy loops (+25 expected) and +45..+55 for 16 lanes of short-lived workers whose own CPU
 *    summed to +49.7. Process-attributed sampling (summing per-process CPU deltas) is NOT used: a process that exits inside
 *    the window takes its CPU with it, and test workers are exactly that (it read +0 for 16 loops that exited first).
 *    Never Task Manager's `% Processor Utility`, which is frequency-scaled (it read 101.8 while `% Processor Time` read 65.6).
 *  - Memory: on Windows the COMMIT headroom (limit minus total, from `GetPerformanceInfo`), the quantity whose exhaustion is
 *    error 1455; elsewhere `/proc/meminfo` `MemAvailable`.
 *
 * NODE BUILT-INS ONLY, on purpose: this file, `./cli-entry.mjs` and `../fleet-host-gate.mjs` are copied as-is into a CI
 * distro that has no CES tooling (a test asserts the closure). Nothing here decides who may run: it measures, assesses against
 * limits, and waits. A failed measurement is `{measured: false, reason}` - never "idle".
 *
 * @module scripts/lib/host-load
 */
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `off` disables the host gate everywhere it applies (said each time); unset or `on` enables it. */
export const HOST_LOAD_ENV = 'FLEET_HOST_LOAD';
/** A pinned reading, JSON `{"cpuBusyPct": n, "memFreeMb": n}` (either may be omitted = not measured): a test seam, like `FLEET_NOW`. */
export const HOST_LOAD_PIN_ENV = 'FLEET_HOST_LOAD_PIN';
/**
 * The idle reading a TEST RUNNER pins for a whole suite (run-tests.mjs, the fleet test helper) unless a test sets its own: a test
 * must not pass or fail on how busy the machine running it is. The host gate's own tests pin busy and idle explicitly.
 */
export const IDLE_HOST_PIN = '{"cpuBusyPct":5,"memFreeMb":65536}';
/** Defaults and their basis are in the plan (§2.1): 90% (this box read 70-84% under normal work), 4096 MB (derived). */
export const HOST_LIMIT_DEFAULTS = Object.freeze({ cpuMaxPct: 90, memMinFreeMb: 4096, sampleMs: 3000 });
/** The most one PowerShell memory query may take. */
export const PS_CAP_MS = 15_000;
/** A snapshot older than this is stale: a 1-minute publisher may miss one publish. */
export const SNAPSHOT_MAX_AGE_MS = 120_000;
export const SNAPSHOT_FILE = 'host-load.json';
export const SNAPSHOT_MAX_BYTES = 4096;
/** How far in the future a snapshot may be dated (clock skew between Windows and the VM) before it is refused. */
export const SNAPSHOT_MAX_SKEW_MS = 5_000;
/** The exit of anything that did NOT run because the host was busy (the lease's "not granted" code). */
export const HOST_BUSY_EXIT = 75;
/**
 * How long the CI gate waits for a host it CANNOT MEASURE, as opposed to a busy one. The publisher is asked every 30 s, so this is
 * about ten chances; past it, waiting only makes a broken probe look like a hung runner.
 */
export const HOST_UNKNOWN_MAX_MS = 5 * 60_000;

/** A host-load variable that is set but unusable: a typo must never silently fall back to a default. */
export class HostLoadConfigError extends Error {}

const LIMIT_VARS = Object.freeze({
  cpuMaxPct: ['FLEET_HOST_CPU_MAX_PCT', 1, 100],
  memMinFreeMb: ['FLEET_HOST_MEM_MIN_FREE_MB', 0, 10_000_000],
  sampleMs: ['FLEET_HOST_SAMPLE_MS', 100, 60_000],
});

/** The limits in force: defaults, overridden by whole-number variables in range; anything else throws. */
export function hostLimits(env = process.env) {
  const out = { ...HOST_LIMIT_DEFAULTS };
  for (const [key, [name, lo, hi]] of Object.entries(LIMIT_VARS)) {
    const raw = env[name];
    if (raw === undefined || raw === '') continue;
    const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < lo || n > hi) throw new HostLoadConfigError(`${name} must be a whole number from ${lo} to ${hi} (got ${JSON.stringify(raw)})`);
    out[key] = n;
  }
  return out;
}

/** Is the gate switched off? `off` yes; unset, empty or `on` no; anything else throws. */
export function hostGateDisabled(env = process.env) {
  const v = env[HOST_LOAD_ENV];
  if (v === undefined || v === '' || v === 'on') return false;
  if (v === 'off') return true;
  throw new HostLoadConfigError(`${HOST_LOAD_ENV} must be "on" or "off" (got ${JSON.stringify(v)})`);
}

// ── CPU ──────────────────────────────────────────────────────────────────────

/** Summed busy and total CPU time across all cores, from `os.cpus()`. */
export const cpuTimes = (list) => list.reduce((a, c) => {
  const t = c.times; const total = t.user + t.nice + t.sys + t.idle + t.irq;
  return { busy: a.busy + total - t.idle, total: a.total + total };
}, { busy: 0, total: 0 });

const defaultSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const t = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); resolve(); };
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

/** Inside WSL the counters are the VM's, not the Windows host's. */
export function cpuScope({ platform = process.platform, readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  if (platform !== 'linux') return 'host';
  try { return /microsoft/i.test(readFile('/proc/sys/kernel/osrelease')) ? 'wsl-vm' : 'host'; } catch { return 'host'; }
}

/**
 * Kernel busy share over `sampleMs`. Never throws.
 * @returns {Promise<{measured: true, busyPct: number, cores: number, sampleMs: number, scope: string} | {measured: false, reason: string}>}
 */
export async function sampleCpuBusy({ cpus = () => os.cpus(), sleep = defaultSleep, sampleMs = HOST_LIMIT_DEFAULTS.sampleMs, signal, scope = 'host' } = {}) {
  try {
    const a = cpuTimes(cpus()); await sleep(sampleMs, signal);
    if (signal?.aborted) return { measured: false, reason: 'stopped during the sample' };
    const list = cpus(); const b = cpuTimes(list);
    const total = b.total - a.total;
    if (!(total > 0) || !list.length) return { measured: false, reason: 'the CPU counters did not advance' };
    return { measured: true, busyPct: Math.max(0, Math.min(100, Math.round(((b.busy - a.busy) / total) * 100))), cores: list.length, sampleMs, scope };
  } catch (e) { return { measured: false, reason: e.message }; }
}

// ── Memory ───────────────────────────────────────────────────────────────────

/**
 * Asks the kernel directly, never WMI/CIM: on 2026-12-20 `Get-CimInstance Win32_OperatingSystem` took 15-37 s on the CI host, past
 * {@link PS_CAP_MS}, so every `--require-host` job waited on a memory reading that never came. This call answered in about 2 s.
 * `GetPerformanceInfo` is system-wide; `GlobalMemoryStatusEx` reports the PROCESS's limit when that is lower (a job object).
 */
const COMMIT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -Namespace Ces -Name Mem -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct Info { public uint Cb; public UIntPtr CommitTotal, CommitLimit, CommitPeak, PhysicalTotal, PhysicalAvailable, SystemCache, KernelTotal, KernelPaged, KernelNonpaged, PageSize; public uint Handles, Processes, Threads; } [DllImport(\"kernel32.dll\", EntryPoint = \"K32GetPerformanceInfo\", SetLastError = true)] public static extern bool Get(out Info i, uint cb);'",
  "$i = New-Object 'Ces.Mem+Info'",
  "if (-not [Ces.Mem]::Get([ref]$i, [Runtime.InteropServices.Marshal]::SizeOf($i))) { throw 'GetPerformanceInfo failed' }",
  "$limit = $i.CommitLimit.ToUInt64(); $used = $i.CommitTotal.ToUInt64(); $kb = $i.PageSize.ToUInt64() / 1024",
  "'{0} {1}' -f [long]($limit * $kb), [long]([math]::Max(0, [double]$limit - $used) * $kb)",
].join('; ');

/** Windows PowerShell by ABSOLUTE path (never a PATH lookup), so a planted `powershell.exe` cannot answer. */
export function windowsPowerShell(env = process.env) {
  const root = [env.SystemRoot, env.windir].find((r) => typeof r === 'string' && /^[A-Za-z]:[\\/]/.test(r)) ?? 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** `<commit limit KB> <free commit KB>` -> MB figures, or null. */
export function parseCommit(stdout) {
  const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(String(stdout).trim());
  if (!m) return null;
  const limitKb = Number(m[1]); const freeKb = Number(m[2]);
  if (!(limitKb > 0) || freeKb > limitKb) return null;
  return { kind: 'commit', totalMb: Math.round(limitKb / 1024), freeMb: Math.round(freeKb / 1024), usedPct: Math.round(100 * (1 - freeKb / limitKb)) };
}

/** `/proc/meminfo` -> available memory in MB, or null. */
export function parseMeminfo(text) {
  const total = /^MemTotal:\s+(\d+)\s+kB/m.exec(String(text)); const avail = /^MemAvailable:\s+(\d+)\s+kB/m.exec(String(text));
  if (!total || !avail) return null;
  const t = Number(total[1]); const a = Number(avail[1]);
  if (!(t > 0)) return null;
  return { kind: 'available', totalMb: Math.round(t / 1024), freeMb: Math.round(a / 1024), usedPct: Math.round(100 * (1 - a / t)) };
}

/**
 * Free commit (Windows) or available memory (Linux), within `timeoutMs`. A stop kills the PowerShell child. Never throws.
 * @returns {Promise<{measured: true, kind: 'commit'|'available', totalMb: number, freeMb: number, usedPct: number} | {measured: false, reason: string}>}
 */
export function readMemory({ platform = process.platform, env = process.env, execFile = cp.execFile, readFile = (p) => fs.readFileSync(p, 'utf8'), timeoutMs = PS_CAP_MS, signal } = {}) {
  if (platform === 'linux') {
    try {
      const m = parseMeminfo(readFile('/proc/meminfo'));
      return Promise.resolve(m ? { measured: true, ...m } : { measured: false, reason: '/proc/meminfo has no MemTotal/MemAvailable' });
    } catch (e) { return Promise.resolve({ measured: false, reason: `cannot read /proc/meminfo (${e.code ?? e.message})` }); }
  }
  if (platform !== 'win32') return Promise.resolve({ measured: false, reason: `no memory reading for ${platform}` });
  if (signal?.aborted) return Promise.resolve({ measured: false, reason: 'stopped before the memory query' });
  return new Promise((resolve) => {
    let child;
    const onAbort = () => { try { child?.kill(); } catch { /* already gone */ } };
    try {
      child = execFile(windowsPowerShell(env), ['-NoProfile', '-NonInteractive', '-Command', COMMIT_SCRIPT], { encoding: 'utf8', timeout: Math.max(1, timeoutMs), windowsHide: true }, (err, stdout) => {
        signal?.removeEventListener?.('abort', onAbort);
        if (signal?.aborted) { resolve({ measured: false, reason: 'stopped during the memory query' }); return; }
        if (err) { resolve({ measured: false, reason: err.killed ? `the commit query took more than ${Math.round(timeoutMs / 1000)} s` : `the commit query failed (${err.code ?? err.message})` }); return; }
        const c = parseCommit(stdout);
        resolve(c ? { measured: true, ...c } : { measured: false, reason: 'the commit query returned no figures' });
      });
      signal?.addEventListener?.('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort(); // aborted while the child was being created: the listener above would never fire
    } catch (e) { resolve({ measured: false, reason: `the commit query could not start (${e.message})` }); }
  });
}

// ── One reading ──────────────────────────────────────────────────────────────

/** A pinned reading from `FLEET_HOST_LOAD_PIN`, or null when unset; an unusable pin throws. */
export function pinnedLoad(env = process.env, now = new Date()) {
  const raw = env[HOST_LOAD_PIN_ENV];
  if (raw === undefined || raw === '') return null;
  let p;
  try { p = JSON.parse(raw); } catch { throw new HostLoadConfigError(`${HOST_LOAD_PIN_ENV} is not JSON: ${raw}`); }
  const okNum = (v, hi) => v === undefined || (Number.isFinite(v) && v >= 0 && v <= hi);
  const plain = p !== null && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).every((k) => k === 'cpuBusyPct' || k === 'memFreeMb');
  if (!plain || !okNum(p.cpuBusyPct, 100) || !okNum(p.memFreeMb, 1e9)) throw new HostLoadConfigError(`${HOST_LOAD_PIN_ENV} must be {"cpuBusyPct": 0-100, "memFreeMb": n}, either optional (got ${raw})`);
  return {
    v: 1, at: now.toISOString(), source: 'pin', host: os.hostname(),
    cpu: p.cpuBusyPct === undefined ? { measured: false, reason: 'not in the pin' } : { measured: true, busyPct: Math.round(p.cpuBusyPct), cores: 0, sampleMs: 0, scope: 'host' },
    memory: p.memFreeMb === undefined ? { measured: false, reason: 'not in the pin' } : { measured: true, kind: 'commit', freeMb: Math.round(p.memFreeMb) },
  };
}

/**
 * One reading of the host: CPU and memory measured CONCURRENTLY, each capped by `budgetMs`, so a reading never runs past a
 * caller's deadline; under {@link MIN_MEASURE_MS} nothing is sampled and both parts say why. Never throws except for an unusable pin or limit variable (HostLoadConfigError).
 */
export async function measureHostLoad({
  env = process.env, platform = process.platform, cpus = () => os.cpus(), sleep = defaultSleep, execFile = cp.execFile,
  readFile = (p) => fs.readFileSync(p, 'utf8'), now = () => new Date(), budgetMs = Infinity, signal,
} = {}) {
  const pinned = pinnedLoad(env, now());
  if (pinned) return pinned;
  const { sampleMs } = hostLimits(env);
  const none = (reason) => ({ v: 1, at: now().toISOString(), source: 'local', host: os.hostname(), cpu: { measured: false, reason }, memory: { measured: false, reason } });
  if (signal?.aborted) return none('stopped');
  // A budget is honoured as given (code audit R3 M4): too little time to sample anything is said, never stretched to a floor.
  if (budgetMs < MIN_MEASURE_MS) return none(`no time left to measure (${Math.max(0, Math.round(budgetMs))} ms)`);
  const cap = (ms) => Math.min(ms, budgetMs);
  const [cpu, memory] = await Promise.all([
    sampleCpuBusy({ cpus, sleep, sampleMs: cap(sampleMs), signal, scope: cpuScope({ platform, readFile }) }),
    readMemory({ platform, env, execFile, readFile, timeoutMs: cap(PS_CAP_MS), signal }),
  ]);
  return { v: 1, at: now().toISOString(), source: 'local', host: os.hostname(), cpu, memory };
}

/** Below this budget nothing is sampled: a sample that short says nothing. */
export const MIN_MEASURE_MS = 100;

/** The longest one local measurement can take: the caller runs one-shot below this (plan §2.1). */
export const fullMeasureMs = (env = process.env) => hostLimits(env).sampleMs + PS_CAP_MS;

// ── Assessment: the ONE oracle for "saturated" ──────────────────────────────

/**
 * A part is MEASURED only when it says so AND carries a usable figure: `{"measured": true}` alone (a malformed or hostile
 * snapshot) is unmeasured, never "ok" (code audit R1 H2).
 */
export function validCpu(c) { return c?.measured === true && Number.isFinite(c.busyPct) && c.busyPct >= 0 && c.busyPct <= 100; }
export function validMemory(m) { return m?.measured === true && Number.isFinite(m.freeMb) && m.freeMb >= 0 && (m.totalMb === undefined || (Number.isFinite(m.totalMb) && m.totalMb > 0 && m.freeMb <= m.totalMb)); }
const normCpu = (c) => (validCpu(c) ? c : c?.measured === true ? { measured: false, reason: 'its CPU reading carries no usable figure' } : (c ?? { measured: false, reason: 'no reading' }));
const normMem = (m) => (validMemory(m) ? m : m?.measured === true ? { measured: false, reason: 'its memory reading carries no usable figure' } : (m ?? { measured: false, reason: 'no reading' }));

const gb = (mb) => `${(mb / 1024).toFixed(1)} GB`;
const cpuText = (c, limits) => (c.measured
  ? `CPU ${c.busyPct}% busy${c.cores ? ` across ${c.cores} cores` : ''}${c.scope === 'wsl-vm' ? ' (this WSL VM only)' : ''} (limit ${limits.cpuMaxPct}%)`
  : `CPU NOT measured (${c.reason})`);
const memText = (m, limits) => (m.measured
  ? `${m.kind === 'commit' ? 'commit' : 'memory'} ${gb(m.freeMb)} free${m.totalMb ? ` of ${gb(m.totalMb)}` : ''} (needs ${gb(limits.memMinFreeMb)} free)`
  : `memory NOT measured (${m.reason})`);

/**
 * Verdict table (plan §2.1): a measured part that is over its limit makes it `busy`; otherwise any measured part makes it
 * `ok` (the part that failed is named in the text); nothing measured is `unmeasured`, never `ok`.
 * @returns {{verdict: 'ok'|'busy'|'unmeasured', reasons: string[], text: string, at?: string, source?: string}}
 */
export function assessHostLoad(load, limits = HOST_LIMIT_DEFAULTS) {
  const cpu = normCpu(load?.cpu);
  const mem = normMem(load?.memory);
  const reasons = [];
  if (cpu.measured && cpu.busyPct >= limits.cpuMaxPct) reasons.push(cpuText(cpu, limits));
  if (mem.measured && mem.freeMb < limits.memMinFreeMb) reasons.push(memText(mem, limits));
  const verdict = reasons.length ? 'busy' : (cpu.measured || mem.measured ? 'ok' : 'unmeasured');
  const pin = load?.source === 'pin' ? ' [pinned by FLEET_HOST_LOAD_PIN]' : '';
  return { verdict, reasons, text: `${cpuText(cpu, limits)}; ${memText(mem, limits)}${pin}`, at: load?.at, source: load?.source };
}

/**
 * THE one host-load decision (consumer report 60e2ca53): measure over `hostLimits(env).sampleMs` (the ONE window) and assess
 * against the SAME limits (the ONE threshold). The gate's `check`, the lease's host gate and `lease status` all call this and
 * nothing else, so one reading yields one verdict: before, `check` sampled 3000 ms and `lease status` 1000 ms, each applied
 * the 90% limit to its own sample, and they disagreed within the minute. The rule is STATELESS (no hysteresis band: a band
 * needs the previous verdict and two callers cannot share one); both callers print `windowText(load)` so the window is stated.
 * @returns {Promise<{load: object, assessment: object, limits: object, window: string}>}
 */
export async function measureAndAssess({ env = process.env, measure = measureHostLoad, ...opts } = {}) {
  const limits = hostLimits(env);
  const load = await measure({ env, ...opts });
  return { load, assessment: assessHostLoad(load, limits), limits, window: windowText(load) };
}

/** The window a reading was taken over, in words ("sampled over 3000 ms", "pinned"), for every printer of it. */
export function windowText(load) {
  if (load?.source === 'pin') return 'pinned';
  const ms = load?.cpu?.measured ? load.cpu.sampleMs : null;
  return ms ? `sampled over ${ms} ms` : 'not sampled';
}

// ── Waiting ──────────────────────────────────────────────────────────────────

/**
 * Wait, bounded, until the host is not busy (plan §2.1 "Deadlines"). `measure({budgetMs, signal})` and `assess(reading)` are
 * injected so the gate (CI) and the audit share this loop. One-shot when `waitMin` is 0 or what the deadline leaves is shorter
 * than `minMeasureMs`: one assessment decides. Otherwise every result that completes at or after the deadline ends the wait as
 * `host-busy` whatever its verdict, so a wait that began is never admitted late. `unmeasured` proceeds, said by the caller.
 * An assessment marked `hostUnknown` (nothing is busy, the required host reading is missing) ends the wait as `host-unmeasured`
 * once that has lasted `unknownMaxMs` without a break.
 * @returns {Promise<{ok: true, assessment: object, waitedMs: number} | {ok: false, code: 'host-busy'|'host-unmeasured'|'stopped', assessment: object|null, waitedMs: number}>}
 */
export async function waitForHostCapacity({
  waitMin = 0, pollMs = 30_000, measure, assess = (r) => r, sleep = defaultSleep, now = () => Date.now(), log = () => {},
  signal, deadlineMs = null, minMeasureMs = 0, unknownMaxMs = Infinity,
}) {
  const start = now();
  let deadline = start + Math.max(0, waitMin) * 60_000;
  if (Number.isFinite(deadlineMs)) deadline = Math.min(deadline, deadlineMs);
  const external = Number.isFinite(deadlineMs);
  const oneShot = waitMin <= 0 || deadline - start < minMeasureMs;
  const end = (ok, code, assessment) => ({ ok, ...(code ? { code } : {}), assessment, waitedMs: now() - start });
  // An enclosing deadline already past leaves no time to start anything: refused without measuring (code audit R2 H3/H4).
  if (external && start >= deadlineMs) return end(false, 'host-busy', { verdict: 'busy', reasons: ['no time is left before the enclosing deadline'], text: 'not measured: the enclosing deadline has passed' });
  // Every deadline in force binds, in one-shot mode too (code audit R3 H1): a positive wait's own (already the earlier of it and
  // an enclosing one), else the enclosing one; only a zero wait with no enclosing deadline is unbounded.
  const bound = waitMin > 0 ? deadline : (external ? deadlineMs : Infinity);
  let unknownSince = null;
  for (;;) {
    const assessment = assess(await measure({ budgetMs: Number.isFinite(bound) ? Math.max(0, bound - now()) : Infinity, signal }));
    if (signal?.aborted) return end(false, 'stopped', assessment);
    if (now() >= bound) return end(false, 'host-busy', assessment);
    if (assessment.verdict !== 'busy') return end(true, null, assessment);
    if (oneShot) return end(false, 'host-busy', assessment);
    unknownSince = assessment.hostUnknown ? (unknownSince ?? now()) : null;
    if (unknownSince !== null && now() - unknownSince >= unknownMaxMs) return end(false, 'host-unmeasured', assessment);
    const left = deadline - now();
    const wait = Math.max(1, Math.min(pollMs, left));
    log(`${assessment.hostUnknown ? 'host load not measured' : 'host busy'} - ${assessment.reasons.join('; ')}; waiting (next reading in ${Math.round(wait / 1000)} s, at most ${Math.ceil(left / 60_000)} min more)`);
    await sleep(wait, signal);
    if (signal?.aborted) return end(false, 'stopped', assessment);
    // Too little time left for a real sample after a busy reading: refused, never admitted on an empty reading (delta audit M1).
    if (deadline - now() < MIN_MEASURE_MS) return end(false, 'host-busy', assessment);
  }
}

// ── Snapshot: Windows publishes, an isolated CI distro reads ────────────────

/** Write `load` atomically (tmp + rename) as `<dir>/host-load.json`. Throws on failure (the publisher must see it). */
export function writeSnapshot(dir, load) {
  fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify({ v: 1, at: load.at, host: load.host, load });
  if (Buffer.byteLength(body) > SNAPSHOT_MAX_BYTES) throw new Error(`a host-load snapshot over ${SNAPSHOT_MAX_BYTES} bytes was refused`);
  const file = path.join(dir, SNAPSHOT_FILE);
  const tmp = path.join(dir, `.${SNAPSHOT_FILE}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, body);
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); throw e; }
  return file;
}

const isPart = (p) => p && typeof p === 'object' && typeof p.measured === 'boolean'
  && (p.measured ? true : typeof p.reason === 'string');

/**
 * Read a snapshot: a regular file (never followed through a link), at most 4 KB, schema-checked, and fresh. Never throws.
 * @returns {{measured: true, load: object, ageMs: number} | {measured: false, reason: string, ageMs?: number}}
 */
export function readSnapshot(file, now = new Date(), maxAgeMs = SNAPSHOT_MAX_AGE_MS) {
  // ONE handle, opened without following a link or blocking on a FIFO, checked with fstat and read bounded (code audit R4 H3): a
  // path swapped between a stat and a read is never read through.
  let fd; let text;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); } catch (e) {
    return { measured: false, reason: e.code === 'ENOENT' ? `no host snapshot at ${file} (is the Windows publisher installed?)` : `cannot open ${file} (${e.code ?? e.message})` };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { measured: false, reason: `${file} is not a regular file` };
    if (st.size > SNAPSHOT_MAX_BYTES) return { measured: false, reason: `${file} is ${st.size} bytes, more than a snapshot's ${SNAPSHOT_MAX_BYTES}` };
    const buf = Buffer.alloc(SNAPSHOT_MAX_BYTES + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (n > SNAPSHOT_MAX_BYTES) return { measured: false, reason: `${file} grew past a snapshot's ${SNAPSHOT_MAX_BYTES} bytes while being read` };
    text = buf.subarray(0, n).toString('utf8');
  } catch (e) { return { measured: false, reason: `cannot read ${file} (${e.code ?? e.message})` }; } finally { fs.closeSync(fd); }
  if (process.platform === 'win32' && fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return { measured: false, reason: `${file} is a link, not a snapshot` };
  let rec;
  try { rec = JSON.parse(text); } catch (e) { return { measured: false, reason: `cannot read ${file} (${e.message})` }; }
  const at = Date.parse(rec?.at);
  if (rec?.v !== 1 || !Number.isFinite(at) || !isPart(rec?.load?.cpu) || !isPart(rec?.load?.memory)) return { measured: false, reason: `${file} is not a host-load snapshot` };
  const ageMs = now.getTime() - at;
  const age = `${Math.round(Math.abs(ageMs) / 60_000)} min`;
  if (ageMs < -SNAPSHOT_MAX_SKEW_MS) return { measured: false, ageMs, reason: `host snapshot is dated ${Math.round(-ageMs / 1000)} s in the future (clocks disagree): not trusted` };
  if (ageMs > maxAgeMs) return { measured: false, ageMs, reason: `host snapshot is ${age} old (limit ${Math.round(maxAgeMs / 60_000)} min): is the Windows publisher still running?` };
  return { measured: true, load: rec.load, ageMs };
}

/**
 * The CI gate's assessment: busy when THIS machine's view (the VM, inside WSL) or a fresh host snapshot is busy. With
 * `requireHost`, host evidence means a fresh snapshot whose CPU AND memory were both measured; anything less is unknown
 * capacity and counts as busy (plan §2.1), so a dead or degraded publisher cannot silently remove protection. `hostUnknown` says
 * that is the ONLY reason: nothing measured was busy.
 */
export function assessForGate({ local, snapshot: read, requireHost = false, limits = HOST_LIMIT_DEFAULTS }) {
  // Provenance PER PART, whatever --require-host says (code audit R5, R6): only a reading OF THE WINDOWS HOST is host evidence - a
  // measured CPU part scoped exactly `host`, a measured memory part of kind `commit`. A part taken inside a VM (a publisher run in
  // WSL by mistake) is never shown or used as host; a part that simply failed stays unmeasured and never discards the other one,
  // so a busy host CPU reading still holds back when the memory query failed.
  const hostPart = (p, ok, what) => (p?.measured !== true || ok(p) ? p : { measured: false, reason: `its ${what} reading was not taken on the Windows host` });
  const snapshot = !read.measured ? read : { ...read, load: { ...read.load, cpu: hostPart(read.load.cpu, (c) => c.scope === 'host', 'CPU'), memory: hostPart(read.load.memory, (m) => m.kind === 'commit', 'memory') } };
  const here = assessHostLoad(local, limits);
  const host = snapshot.measured ? assessHostLoad(snapshot.load, limits) : null;
  const ageText = snapshot.measured ? `host snapshot ${Math.max(0, Math.round(snapshot.ageMs / 1000))} s old` : `Windows-side load NOT measured: ${snapshot.reason}`;
  const reasons = [...here.reasons.map((r) => `this machine: ${r}`), ...(host ? host.reasons.map((r) => `host: ${r}`) : [])];
  const full = snapshot.measured && validCpu(snapshot.load.cpu) && validMemory(snapshot.load.memory);
  const gap = !snapshot.measured ? snapshot.reason : [['CPU', normCpu(snapshot.load.cpu)], ['memory', normMem(snapshot.load.memory)]]
    .filter(([, p]) => !p.measured).map(([n, p]) => `${n}: ${p.reason}`).join('; ');
  const hostUnknown = requireHost && !full && reasons.length === 0;
  if (requireHost && !full) reasons.push(`host load unknown (${gap}) and --require-host is set`);
  const verdict = reasons.length ? 'busy' : (here.verdict === 'ok' || host?.verdict === 'ok' ? 'ok' : 'unmeasured');
  return { verdict, reasons, hostUnknown, text: `this machine: ${here.text} | ${host ? `host: ${host.text}; ` : ''}${ageText}` };
}
