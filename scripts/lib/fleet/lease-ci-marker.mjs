/**
 * @fileoverview A same-host CI job's "CI running" marker (plan docs/plans/fleet-lease-ci-running-marker.md): a small file a
 * self-hosted CI job writes into the machine lease directory with node built-ins only, so a CI clone that has none of the
 * lease tooling (it lives in a consumer's gitignored `scripts/.claude-skills/`) can still make local heavy runs back off.
 *
 * This module owns both ends of that contract: {@link CI_MARKER_WORKFLOW_STEPS}, the two workflow steps a consumer pastes
 * (quoted byte-for-byte in `skills/fleet/references/lease.md`), and {@link readCiMarkers}, which the grant path reads.
 * Nothing is inferred: `CI` and `GITHUB_ACTIONS` are never read; the marker is the declaration.
 *
 * Liveness reuses what the lease already has (D2, D3): the marker records a KEEPER process's pid, which `provedGone` (the
 * waiting-runner rule) proves dead in this process scope; and every marker stops counting `LIMITS.ciMarkerMaxMs` after it
 * was written, whatever its pid says.
 *
 * @module scripts/lib/fleet/lease-ci-marker
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { LIMITS, MACHINE_DIR_ENV, MACHINE_DIR_NAME, defaultProbe, hhmmOf, iso, provedGone } from './lease-model.mjs';

/** The folder, inside the lease directory, that holds one marker file per running CI job. */
export const CI_MARKER_DIR = 'ci-running';
/** The job environment variable the write step exports (through `GITHUB_ENV`) so the remove step can find its own marker. */
export const CI_MARKER_ENV = 'FLEET_CI_MARKER';
/** Optional job-level variable: the job's own limit in minutes (its `timeout-minutes`), capping the marker - see `LIMITS`. */
export const CI_MARKER_MAX_ENV = 'FLEET_CI_MAX_MIN';
/**
 * A marker's file name: `<epoch-ms>-<pid>-<16 random hex>.json` - the random part keeps two jobs in different pid scopes (Windows
 * and WSL sharing the folder) from ever sharing a name. Anything else in the folder (a `.tmp` mid-write, a stray file) is ignored.
 */
export const CI_MARKER_NAME = /^\d{1,16}-\d{1,10}-[0-9a-f]{16}\.json$/;
/** How often the keeper beats (touches its marker's mtime) and checks that its job is still running. */
export const CI_MARKER_KEEPER_POLL_MS = 15_000;
/** A marker is ~200 bytes: anything larger is not one of ours, and is never read whole. */
export const CI_MARKER_MAX_BYTES = 4096;
/** At most this many FRESH marker files are opened per read, oldest first; more holds back (`overflow`) - never a silent skip. */
export const CI_MARKER_MAX_FILES = 200;

const MarkerSchema = z.object({
  v: z.literal(1), repo: z.string().min(1).max(200), pid: z.number().int().positive(), scope: z.string().min(1).max(200), at: iso,
  until: iso.optional(),
}).passthrough();

/**
 * The two step scripts (`shell: node {0}`). `pollMs` exists for the tests only: the published steps use the default.
 *
 * Write, in the order plan D2a fixes: resolve the folder exactly as `machineDir` does (unset: `<home>/.claude-fleet`; set but not
 * an absolute path, empty included: refused) and require `GITHUB_ENV` and `RUNNER_TEMP`, writing nothing otherwise; write a
 * sentinel in `RUNNER_TEMP`; start the keeper; publish the marker by tmp + rename; export its path. A failure after the keeper
 * started kills it and removes what was written.
 *
 * The keeper ties the marker to the JOB (plan D2, the cancelled-job path): every beat it touches the marker's mtime, and it
 * deletes the marker and exits as soon as the sentinel is gone - the runner empties `RUNNER_TEMP` at the end of every job,
 * cancelled and timed-out ones included, and again when it starts the next one - or the marker is gone (the remove step), or at
 * the marker's `until`: `FLEET_CI_MAX_MIN` (the job's own `timeout-minutes`; an invalid value fails the step, never a silent
 * default) or, unset, `LIMITS.ciMarkerMaxMs` (GitHub's default job timeout), which no marker outlives. A marker whose beat stopped (the keeper killed, the machine down) stops counting
 * `LIMITS.ciMarkerStaleMs` later.
 */
export function ciMarkerScripts({ pollMs = CI_MARKER_KEEPER_POLL_MS } = {}) {
  const write = [
    "const fs = require('fs'), os = require('os'), path = require('path');",
    `const raw = process.env.${MACHINE_DIR_ENV}, tmp = process.env.RUNNER_TEMP;`,
    `const root = raw === undefined ? path.join(os.homedir(), '${MACHINE_DIR_NAME}') : raw;`,
    `if (!path.isAbsolute(root)) throw new Error('${MACHINE_DIR_ENV} must be an absolute path; no marker written');`,
    "if (!process.env.GITHUB_ENV || !tmp) throw new Error('GITHUB_ENV or RUNNER_TEMP is not set; no marker written');",
    `const cap = process.env.${CI_MARKER_MAX_ENV}, maxMin = cap === undefined ? ${Math.round(LIMITS.ciMarkerMaxMs / 60_000)} : Number(cap);`,
    `if (!Number.isInteger(maxMin) || maxMin < 1 || maxMin > ${Math.round(LIMITS.ciMarkerMaxMs / 60_000)}) throw new Error('${CI_MARKER_MAX_ENV} must be 1-${Math.round(LIMITS.ciMarkerMaxMs / 60_000)}; no marker written');`,
    'const maxMs = maxMin * 60000;',
    `const dir = path.join(root, '${CI_MARKER_DIR}');`,
    'fs.mkdirSync(dir, { recursive: true });',
    "const id = `${Date.now()}-${process.pid}-${require('crypto').randomBytes(8).toString('hex')}`;",
    "const file = path.join(dir, `${id}.json`), job = path.join(tmp, `fleet-ci-${id}`);",
    "fs.writeFileSync(job, '');",
    `const keep = \`const fs = require('fs'), f = \${JSON.stringify(file)}, j = \${JSON.stringify(job)}, t0 = Date.now(); setInterval(() => { if (Date.now() - t0 > \${maxMs} || !fs.existsSync(j)) { fs.rmSync(f, { force: true }); process.exit(0); } try { const t = new Date(); fs.utimesSync(f, t, t); } catch { process.exit(0); } }, ${pollMs});\`;`,
    "const k = require('child_process').spawn(process.execPath, ['-e', keep], { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() });",
    "if (!k.pid) { fs.rmSync(job, { force: true }); throw new Error('no keeper started'); }",
    'k.unref();',
    "const rec = { v: 1, repo: process.env.GITHUB_REPOSITORY || 'unknown', pid: k.pid, scope: `${os.platform()}:${os.hostname()}`, at: new Date().toISOString(), until: new Date(Date.now() + maxMs).toISOString() };",
    'try {',
    '  fs.writeFileSync(`${file}.tmp`, JSON.stringify(rec));',
    '  fs.renameSync(`${file}.tmp`, file);',
    `  fs.appendFileSync(process.env.GITHUB_ENV, '${CI_MARKER_ENV}=' + file + '\\n');`,
    '} catch (e) {',
    '  try { process.kill(k.pid); } catch {}',
    '  for (const p of [`${file}.tmp`, file, job]) fs.rmSync(p, { force: true });',
    '  throw e;',
    '}',
    'console.log(`fleet: CI marker ${file}, keeper pid ${k.pid}`);',
  ];
  const remove = [
    "const fs = require('fs'), path = require('path');",
    `const f = process.env.${CI_MARKER_ENV};`,
    'if (!f) process.exit(0);',
    `if (path.basename(path.dirname(f)) !== '${CI_MARKER_DIR}' || !${CI_MARKER_NAME}.test(path.basename(f))) throw new Error(\`not a CI marker path: \${f}\`);`,
    'fs.rmSync(f, { force: true });',
  ];
  return { write: `${write.join('\n')}\n`, remove: `${remove.join('\n')}\n`, writeLines: write, removeLines: remove };
}

const PUBLISHED = ciMarkerScripts();
/** The write step's script as a file body (exported for the round-trip test, which runs exactly what the snippet carries). */
export const CI_MARKER_WRITE_SCRIPT = PUBLISHED.write;
/** The remove step's script as a file body. */
export const CI_MARKER_REMOVE_SCRIPT = PUBLISHED.remove;

const indent = (lines, pad) => lines.map((l) => `${pad}${l}`).join('\n');

/**
 * The exact workflow steps a consumer pastes - ONE PAIR PER HEAVY JOB (plan D7): the write step right before the job's first
 * heavy step (cheap guards such as a superseded-run check go first, so a run about to cancel itself never holds the host), the
 * remove step last, `if: always()`. Both `continue-on-error`: a marker that cannot be written is a visible failed step, never a
 * failed CI job.
 */
export const CI_MARKER_WORKFLOW_STEPS = [
  '      # One pair per heavy job. After cheap guards (a superseded-run check), right before the first heavy step:',
  '      - name: Declare CI running on this host (fleet lease)',
  '        continue-on-error: true',
  '        shell: node {0}',
  '        run: |',
  indent(PUBLISHED.writeLines, '          '),
  "      # ... this job's heavy steps ...",
  '      - name: Remove the CI-running marker (fleet lease)',
  '        if: always()',
  '        continue-on-error: true',
  '        shell: node {0}',
  '        run: |',
  indent(PUBLISHED.removeLines, '          '),
].join('\n');

const min = (ms0) => Math.round(ms0 / 60_000);

/**
 * Classify one marker file. Freshness is the file's mtime, which the keeper touches every beat: the one clock a readable and an
 * unreadable marker both carry. The record's own `at` caps a beating marker at the max age.
 * @param {{file: string, mtimeMs: number, text: string|null, readError?: string}} f
 * @returns {{file: string, state: 'implausible'|'stale'|'expired'|'unreadable'|'dead'|'unverifiable'|'live', honoured: boolean, reason: string, since: string, startedAt?: string, repo?: string, pid?: number}}
 */
export function classifyCiMarker(f, now, probe = defaultProbe()) {
  const beat = new Date(f.mtimeMs).toISOString();
  const base = { file: f.file, since: beat };
  // Dated in the future (a clock moved back): no age can bound it, so it is not honoured, and said.
  if (f.mtimeMs - now.getTime() > LIMITS.ciMarkerStaleMs) return { ...base, state: 'implausible', honoured: false, reason: `its last beat (${beat}) is in the future` };
  if (now.getTime() - f.mtimeMs > LIMITS.ciMarkerStaleMs) {
    return { ...base, state: 'stale', honoured: false, reason: `its keeper last beat at ${beat}, more than ${min(LIMITS.ciMarkerStaleMs)} min ago` };
  }
  let rec;
  try {
    if (f.text === null) throw new Error(f.readError ?? 'unreadable');
    const parsed = MarkerSchema.safeParse(JSON.parse(f.text));
    if (!parsed.success) throw new Error(`${parsed.error.issues[0].path.join('.') || '(root)'}: ${parsed.error.issues[0].message}`);
    rec = parsed.data;
  } catch (e) {
    // Never read as "no CI": honoured while it is fresh, and said.
    return { ...base, state: 'unreadable', honoured: true, reason: `cannot read it (${e.message}); honoured until ${min(LIMITS.ciMarkerStaleMs)} min after its last beat` };
  }
  // `startedAt`: when the job began, known only from a readable record (an unreadable or overflow entry carries none).
  const who = { repo: rec.repo, pid: rec.pid, since: rec.at, startedAt: rec.at };
  if (Date.parse(rec.at) - now.getTime() > LIMITS.ciMarkerStaleMs) return { ...base, ...who, state: 'implausible', honoured: false, reason: `written in the future (${rec.at})` };
  const end = Math.min(rec.until ? Date.parse(rec.until) : Infinity, Date.parse(rec.at) + LIMITS.ciMarkerMaxMs);
  if (now.getTime() > end) return { ...base, ...who, state: 'expired', honoured: false, reason: `past its end, ${new Date(end).toISOString()}` };
  if (provedGone(rec, probe)) return { ...base, ...who, state: 'dead', honoured: false, reason: `its keeper pid ${rec.pid} is no longer running` };
  if (rec.scope !== probe.scope) {
    return { ...base, ...who, state: 'unverifiable', honoured: true, reason: `its keeper pid ${rec.pid} belongs to ${rec.scope}, not this process scope (${probe.scope}); honoured while it beats` };
  }
  return { ...base, ...who, state: 'live', honoured: true, reason: `its keeper pid ${rec.pid} is running` };
}

/** Open flags: never follow a symlink, never block on a FIFO substituted after the `lstat` - where the platform has them (POSIX). */
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

/** `lstat` one entry: null when it vanished since the listing (its job ended), `{indeterminate}` when it cannot be stat-ed. */
function statEntry(file) {
  try { return fs.lstatSync(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    return { indeterminate: `cannot stat it (${e.code ?? e.message})` };
  }
}

/**
 * Read one marker race-safely (plan D2b): open it without following or blocking, then `fstat` the SAME descriptor - it must be
 * a regular file with the `lstat`'s identity, so an entry substituted between the two is not read through - and take the mtime
 * and at most `CI_MARKER_MAX_BYTES` from that one descriptor.
 * @returns {null | {mtimeMs: number, text: string|null, readError?: string} | {indeterminate: string}} null: it vanished
 */
function readEntry(file, lst) {
  let fd;
  try { fd = fs.openSync(file, OPEN_FLAGS); } catch (e) {
    if (e.code === 'ENOENT') return null;
    if (e.code === 'ELOOP') return { indeterminate: 'it became a symbolic link while being read' };
    return { mtimeMs: lst.mtimeMs, text: null, readError: e.code ?? e.message };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.ino !== lst.ino || st.dev !== lst.dev) return { indeterminate: 'it was replaced while being read' };
    if (st.size > CI_MARKER_MAX_BYTES) return { mtimeMs: st.mtimeMs, text: null, readError: `${st.size} bytes, more than a marker's ${CI_MARKER_MAX_BYTES}` };
    const buf = Buffer.alloc(st.size);
    const n = st.size ? fs.readSync(fd, buf, 0, st.size, 0) : 0;
    return { mtimeMs: st.mtimeMs, text: buf.subarray(0, n).toString('utf8') };
  } catch (e) {
    return { mtimeMs: lst.mtimeMs, text: null, readError: e.code ?? e.message };
  } finally { fs.closeSync(fd); }
}

const indeterminate = (file, now, why) => ({ file, since: now.toISOString(), state: 'indeterminate', honoured: false, reason: `${why}; not honoured (no age to bound it)` });

/**
 * Read every CI marker in `<dir>/ci-running/`. No folder: nothing declared (CI off this host, or none yet). A folder that cannot
 * be listed is `measured: false` and holds nothing back - nothing would ever bound it - and callers say so. Every entry is
 * `lstat`-ed and an expired one is classified from that alone (never opened, never counted); at most `CI_MARKER_MAX_FILES`
 * UNEXPIRED ones are opened, oldest first, and more holds back as `overflow` - bounded by the max age, since each of them expires
 * whether or not a delete succeeds (plan D2c). `reclaim`: delete the markers classified `expired` or `dead`, best effort (a
 * failed delete, e.g. another account's file, is left and stays ignored).
 * @returns {{measured: boolean, reason?: string, markers: object[], honoured: object[], reclaimed: number}}
 */
export function readCiMarkers(dir, now, probe = defaultProbe(), { reclaim = false } = {}) {
  const d = path.join(dir, CI_MARKER_DIR);
  let names;
  try { names = fs.readdirSync(d); } catch (e) {
    if (e.code === 'ENOENT') return { measured: true, markers: [], honoured: [], reclaimed: 0 };
    return { measured: false, reason: `cannot list ${d}: ${e.code ?? e.message}`, markers: [], honoured: [], reclaimed: 0 };
  }
  const markers = [];
  let reclaimed = 0;
  // Reclaim only a marker that can never count again: its keeper proved dead, past its end, or not beaten for longer than any
  // job can run. A merely `stale` one is ignored but KEPT: its keeper may be about to beat again (a host resuming from sleep),
  // and deleting it then would end a live job's hold-back (code-audit R2 H1).
  const gone = (m) => m.state === 'dead' || m.state === 'expired' || (m.state === 'stale' && now.getTime() - Date.parse(m.since) > LIMITS.ciMarkerMaxMs);
  const keep = (m) => {
    if (reclaim && gone(m)) {
      try { fs.rmSync(m.file, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); reclaimed += 1; return; } catch { /* left: still ignored */ }
    }
    markers.push(m);
  };
  let opened = 0;
  let overflow = 0;
  for (const n of names.filter((x) => CI_MARKER_NAME.test(x)).sort()) {
    const file = path.join(d, n);
    const lst = statEntry(file);
    if (lst === null) continue;
    if (lst.indeterminate) { markers.push(indeterminate(file, now, lst.indeterminate)); continue; }
    if (!lst.isFile()) continue; // a symbolic link, a folder or a FIFO is not a marker: never followed, never opened
    // Stale or dated in the future: classified from the `lstat` alone, never opened and never counted toward the capacity.
    if (Math.abs(now.getTime() - lst.mtimeMs) > LIMITS.ciMarkerStaleMs) { keep(classifyCiMarker({ file, mtimeMs: lst.mtimeMs, text: null }, now, probe)); continue; }
    if (opened >= CI_MARKER_MAX_FILES) { overflow += 1; continue; }
    opened += 1;
    const e = readEntry(file, lst);
    if (e === null) continue;
    if (e.indeterminate) { markers.push(indeterminate(file, now, e.indeterminate)); continue; }
    keep(classifyCiMarker({ file, ...e }, now, probe));
  }
  if (overflow) {
    markers.push({ file: d, since: now.toISOString(), state: 'overflow', honoured: true, reason: `${CI_MARKER_MAX_FILES + overflow} unexpired marker files, more than the ${CI_MARKER_MAX_FILES} read; held back until they expire` });
  }
  return { measured: true, markers, honoured: markers.filter((m) => m.honoured), reclaimed };
}

/**
 * The lease probe with the markers on it (plan D5): `ciRunning(now)` reads `<dir>/ci-running/` (reclaiming) each time a decision
 * or a settle asks, inside the caller's `lease.lock` transaction - the same way `isPidAlive` is I/O behind the probe. A folder
 * that cannot be listed is told to `onUnmeasured` once per probe and holds nothing back.
 */
export function withCiMarkers(probe, dir, { onUnmeasured } = {}) {
  let said = false;
  return {
    ...probe,
    ciRunning(now) {
      const r = readCiMarkers(dir, now, probe, { reclaim: true });
      if (!r.measured && !said && onUnmeasured) { said = true; onUnmeasured(r.reason); }
      return r.honoured;
    },
  };
}

/** The refusal text for a fresh grant held back by honoured markers (the oldest is named). */
export function ciRunningReason(honoured) {
  const first = [...honoured].sort((a, b) => Date.parse(a.since) - Date.parse(b.since))[0];
  const more = honoured.length > 1 ? ` and ${honoured.length - 1} more` : '';
  return `CI is running on this host (${first.repo ?? 'a CI job'}, marker since ${hhmmOf(new Date(first.since))}${more}): a fresh heavy run waits for it to end`;
}

/** The `lease status` lines for the markers: silent when there are none. */
export function ciMarkerLines(read) {
  if (!read.measured) return [`  CI markers: UNMEASURED (${read.reason}); nothing is held back for them`];
  return read.markers.map((m) => `  CI marker ${path.basename(m.file)}: ${m.repo ?? '?'} since ${hhmmOf(new Date(m.since))} - ${m.honoured ? 'HOLDS BACK fresh heavy runs' : 'ignored'} (${m.state}: ${m.reason})`);
}

/**
 * The marker this process's CI job declared (plan D6): the path in `FLEET_CI_MARKER` when it IS a marker (its folder and name)
 * and the file exists, else null - a stale or partially exported value never counts.
 */
export function declaredCiMarker(env = process.env) {
  const f = env[CI_MARKER_ENV];
  if (typeof f !== 'string' || !f || path.basename(path.dirname(f)) !== CI_MARKER_DIR || !CI_MARKER_NAME.test(path.basename(f))) return null;
  try { return fs.lstatSync(f).isFile() ? f : null; } catch { return null; }
}
