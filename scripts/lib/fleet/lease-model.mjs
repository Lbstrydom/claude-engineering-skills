/**
 * @fileoverview The machine lease's model: location, record schema, the store, time, heavy-slot classification, and the
 * building blocks of a decision (journal, waiter list, window conflicts). Pure except the store functions. The POLICY
 * (acquire, release, announce, ...) is in `lease.mjs`, which re-exports this module's public surface.
 *
 * Split out of `lease.mjs` when gaps and turns would have taken it past the 1000-line size ratchet (plan
 * docs/plans/fleet-lease-turns-and-journal.md). No behaviour changed in the split.
 *
 * @module scripts/lib/fleet/lease-model
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { atomicWriteFileSync } from '../file-io.mjs';
import { isPidAlive, withFileLockSync, sleepSync } from '../file-lock.mjs';

export const LEASE_SCHEMA_VERSION = 1;
export const LEASE_FILE = 'lease.json';
export const LEASE_LOCK = 'lease.lock';
export const KINDS = Object.freeze(['gate', 'test', 'timing', 'maintenance']);
export const WINDOW_KINDS = Object.freeze(['quiet', 'ci']);
export const EVENT_KINDS = Object.freeze(['forced-release', 'taken-over', 'corrupt-recovered', 'window-cleared']);

export const MIN = 60_000;
const HOUR = 60 * MIN;
/** Every limit is an inclusive maximum. */
export const LIMITS = Object.freeze({
  defaultForMin: 30, maxForMin: 180, noteMax: 200,
  maxWindows: 50, maxWindowsPerRepo: 10, maxHorizonMs: 14 * 24 * HOUR, maxWindowMs: 24 * HOUR,
  maxPeak: 8, maxEvents: 20, pruneAfterMs: HOUR,
  /** The journal is a ring like `events`: the newest entries are kept, so a write is never refused for lack of room. */
  maxJournal: 200,
  /** One waiter per repo, at most this many repos; a waiter older than `maxWaitMs` is dropped as expired. */
  maxWaiters: 20, maxWaitMs: 12 * HOUR, defaultWaitMin: 30,
  /** Granted gaps: at most this many per window. */
  maxGapsPerWindow: 5,
  /** Turns: the default length is per machine (`turnMin`, 15 to 240); a repo between jobs keeps its turn this long. */
  defaultTurnMin: 60, minTurnMin: 15, maxTurnMin: 240, batchGapMs: 10 * MIN,
  /** A head that has been continuously able to take the slot this long, and has not, goes to the back of the queue. */
  claimMs: 15 * MIN,
  /** `fleet next` mentions a window that is active or starts within this long. */
  nextHorizonMs: 4 * HOUR,
  /** `lease run`'s heartbeat: every `heartbeatMs` while its job runs, the lease is renewed to now + `heartbeatRenewMs`, never past
   *  the run's ceiling (`--timeout`, else `heartbeatMaxMs`). A tree idle for `treeIdleMs` stops renewing, so only a lost or hung run
   *  ever expires — and a person, never a waiter, decides to force it. */
  heartbeatMs: MIN, heartbeatRenewMs: 10 * MIN, heartbeatMaxMs: 12 * HOUR, treeIdleMs: 30 * MIN,
  /** A `lease run` whose tree used no CPU this long (and whose sampling is healthy) may be preempted by another repo, when
   *  `heavySlots` is 2. derived: a test suite or gate grows CPU or changes its process set on nearly every 1-minute beat, and
   *  API-bound work never takes the slot, so only a network call sits quiet inside one. Plan fleet-lease-two-slots D4. */
  reclaimIdleMs: 10 * MIN,
  /** Reclaimed runs tracked at once; a full list refuses further reclaim. */
  maxDormant: 4,
  /** Past this many refusals of one waiter on an expired slot, `fleet next` and the checkpoint footer name the holder. */
  stuckRefusals: 20,
  /** `lease run` processes waiting in one repo's entry: at most this many; one that has not polled for `runnerStaleMs` is gone
   *  (20 polls at the default 30 s - it also covers a pid in another process scope, which nothing here can probe). */
  maxRunners: 10, runnerStaleMs: 10 * MIN,
  /** A same-host CI job's "CI running" marker (plan fleet-lease-ci-running-marker D2): its keeper touches it every 15 s, so one
   *  untouched for `ciMarkerStaleMs` has no running job behind it. A beating one ends at its `until`: the job's own
   *  `FLEET_CI_MAX_MIN`, else `ciMarkerMaxMs` (GitHub's default job timeout), which no marker outlives. */
  ciMarkerStaleMs: 3 * MIN, ciMarkerMaxMs: 6 * HOUR,
});

/** A `lease run`'s priority INSIDE its own repo's queue entry (never across repos): `high` is for the train. */
export const PRIORITIES = Object.freeze(['normal', 'high']);
export const PRIORITY_RANK = Object.freeze({ normal: 0, high: 1 });
export const rankOf = (p) => PRIORITY_RANK[p ?? 'normal'] ?? 0;

/**
 * When a SECOND heavy run may start (plan fleet-lease-two-slots-and-idle-reclaim D3). Every figure is `derived` from 2026-12-13
 * measurements on the dev box (i9-13900K, 32 threads; `os.cpus()` kernel busy, 5 s windows), and env-overridable.
 */
export const SECOND_SLOT = Object.freeze({
  /** Background with no heavy holder was p90 24.8% (n=49); one AIO gate added +31 points at the median (19.0 -> 50.2%) and
   *  reached 84-94% in its heavy phases. 60% admits beside a run in its quiet phases and refuses beside a busy one. */
  cpuMaxPct: 60,
  /** The first slot's floor (4096 MB) plus one heavy suite's commit (~10 GB, measured 2026-12-05). */
  memMinFreeMb: 14_336,
  /** The host reading must be taken this long after the other run's launch: one gate reached 90% CPU about 30 s after start. */
  settleMs: 2 * 60_000,
  /** ... and be at most this old when the decision is made (3 s sample plus at most the 10 s lock wait, with margin). */
  maxReadingAgeMs: 20_000,
});

export class LeaseConfigError extends Error {
  constructor(message) { super(message); this.name = 'LeaseConfigError'; }
}

// ── Location ────────────────────────────────────────────────────────────────

/** The lease directory's override variable and default folder: the ONE source, also quoted by the CI-marker workflow snippet. */
export const MACHINE_DIR_ENV = 'FLEET_MACHINE_DIR';
export const MACHINE_DIR_NAME = '.claude-fleet';

/**
 * The directory every repo's fleet shares: `FLEET_MACHINE_DIR` (must be absolute), else `<home>/.claude-fleet`.
 * Two OS users, or WSL beside Windows, have different homes: they must set the variable to one shared path.
 */
export function machineDir(env = process.env, homedir = os.homedir()) {
  const raw = env[MACHINE_DIR_ENV];
  if (raw === undefined) return path.join(homedir, MACHINE_DIR_NAME);
  if (String(raw).trim() === '' || !path.isAbsolute(raw)) {
    throw new LeaseConfigError(`${MACHINE_DIR_ENV} must be an absolute path (got ${JSON.stringify(raw)})`);
  }
  return path.resolve(raw);
}

/** Short stable key of a checkout's git common directory: two clones of one repo are two holders. */
export function repoKeyOf(commonDir) {
  // No fallback to the lexical path: a key derived from a different spelling than the other holder's would make one
  // repo two holders (audit H6). An unresolvable path throws, and the caller reports that it cannot identify the repo.
  let real = fs.realpathSync.native(path.resolve(commonDir));
  if (process.platform === 'win32') real = real.toLowerCase();
  return crypto.createHash('sha256').update(real).digest('hex').slice(0, 12);
}

/**
 * The display label for a repo (never compared): `owner/repo` from the origin URL, else the checkout's folder name, else
 * `unknown`. Always 1 to 80 characters with no control characters, so it can never fail the record's schema (audit G1: a
 * repo at a filesystem root has an empty folder name).
 */
export function repoLabel(remoteUrl, toplevel) {
  const m = remoteUrl ? /[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/.exec(String(remoteUrl).trim()) : null;
  const raw = m ? m[1] : (toplevel ? path.basename(String(toplevel).trim()) : '');
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80);
  return clean === '' ? 'unknown' : clean;
}

/** The pid namespace a recorded pid belongs to: Windows and WSL report different platforms. */
export const currentScope = () => `${os.platform()}:${os.hostname()}`;

// ── Schema ──────────────────────────────────────────────────────────────────

const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
export const note = z.string().max(LIMITS.noteMax).regex(NO_CONTROL, 'must not contain control characters');
export const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, 'must be an ISO UTC time ending in Z')
  .refine((s) => Number.isFinite(Date.parse(s)), 'must be a real time');
export const hex = (n) => z.string().regex(new RegExp(`^[0-9a-f]{${n}}$`), `must be ${n} lowercase hex characters`);
export const name = z.string().min(1).max(200).regex(NO_CONTROL, 'must not contain control characters');
/** A holder or repo label: at most 80, so `holder@repo` (161) always fits an event's 200-character `by`. */
const label = z.string().min(1).max(80).regex(NO_CONTROL, 'must not contain control characters');
export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

// `.passthrough()` everywhere: an additive field from a newer checkout must not make this one call the file corrupt.
const HeavySchema = z.object({
  holder: label, repoKey: hex(12), repo: label, kind: z.enum(KINDS), note: note.optional(),
  scope: name, pid: z.number().int().positive().optional(), token: hex(16), startedAt: iso, expiresAt: iso,
  noteAt: iso.optional(),
  /** When the workload itself started (never the grant): set just before the job runs, refreshed by `attach`. */
  launchedAt: iso.optional(),
  /** The last `lease run` heartbeat: when, the tree's CPU then, and when that CPU last moved (absent = never measured). */
  beat: z.object({ reclaimAware: z.boolean().optional(), at: iso, cpuMs: z.number().nonnegative().optional(), procs: z.string().max(64).optional(), sampledAt: iso.optional(), cpuMovedAt: iso.optional(), renewing: z.boolean() }).passthrough().optional(),
}).passthrough().refine((h) => Date.parse(h.startedAt) <= Date.parse(h.expiresAt), { message: 'startedAt is after expiresAt' });
/** A reclaimed run, held WHOLE so it can become a slot record again. `awakeAt`: it showed activity and is counted. */
const DormantSchema = HeavySchema.and(z.object({ reclaimedAt: iso, awakeAt: iso.optional() }).passthrough());
const GapSchema = z.object({ from: iso, until: iso, toRepoKey: hex(12).optional(), toRepo: label.optional(), grantedAt: iso, by: name }).passthrough()
  .refine((g) => Date.parse(g.from) < Date.parse(g.until), { message: 'gap from is not before until' })
  .refine((g) => (g.toRepoKey === undefined) === (g.toRepo === undefined), { message: 'a gap names its recipient by BOTH toRepoKey and toRepo, or neither' });
const WindowSchema = z.object({
  id: z.string().regex(/^w-\d{14}-[0-9a-f]{4}$/), repoKey: hex(12), repo: label, kind: z.enum(WINDOW_KINDS),
  from: iso, until: iso, note: note.optional(), gaps: z.array(GapSchema).optional(),
}).passthrough().refine((w) => Date.parse(w.from) < Date.parse(w.until), { message: 'from is not before until' })
  .refine((w) => (w.gaps ?? []).every((g) => Date.parse(g.from) >= Date.parse(w.from) && Date.parse(g.until) <= Date.parse(w.until)), { message: 'a gap lies outside its window' });
const PeakSchema = z.object({ from: hhmm, to: hhmm }).passthrough();
// ADDITIVE (plan fleet-lease-turns-and-journal D1): these keys are new top-level fields, never new `events` kinds - an older
// checkout's `EventSchema.kind` is an enum, so a new kind there would make the shared file read as corrupt to it. A journal
// `kind` is a free string so a still-newer checkout's kind never makes THIS one call the file corrupt either.
const obj = z.object({}).passthrough();
const JOURNAL_PAYLOAD = new Map(Object.entries({
  acquired: z.object({ mode: z.string(), job: obj }).passthrough(),
  released: z.object({ forced: z.boolean(), job: obj }).passthrough(),
  announced: z.object({ window: z.object({ id: z.string(), kind: z.string(), from: iso, until: iso }).passthrough() }).passthrough(),
  'window-cleared': z.object({ window: z.object({ id: z.string(), kind: z.string() }).passthrough(), ownRepo: z.boolean() }).passthrough(),
  refused: z.object({ refusal: z.object({ op: z.string(), code: z.string() }).passthrough() }).passthrough(),
  waiting: z.object({ episode: z.string(), opener: z.string() }).passthrough(),
  'wait-ended': z.object({ episode: z.string(), reason: z.string(), refusals: z.number().int().min(0) }).passthrough(),
  offered: z.object({ episode: z.string() }).passthrough(),
  'gap-granted': z.object({ window: z.object({ id: z.string() }).passthrough(), gap: obj }).passthrough(),
  'turn-started': z.object({ turn: obj }).passthrough(),
  'turn-ended': z.object({ turn: obj, reason: z.string() }).passthrough(),
}));
// A KNOWN kind must carry the payload the readers (`lease log`, `measureSlotWaits`) dereference; an unknown kind is tolerated.
const JournalSchema = z.object({ at: iso, kind: z.string().min(1).max(40), by: name, repoKey: hex(12).optional() }).passthrough().superRefine((e, ctx) => {
  const payload = JOURNAL_PAYLOAD.get(e.kind); // a Map: a kind named "constructor" or "toString" is an unknown kind, not a prototype hit
  if (!payload) return;
  const r = payload.safeParse(e);
  if (!r.success) for (const i of r.error.issues) ctx.addIssue({ code: 'custom', path: i.path, message: `journal ${e.kind} entry: ${i.message}` });
});
const RunnerSchema = z.object({
  holder: label, pid: z.number().int().positive(), scope: name, priority: z.enum(PRIORITIES), forMin: z.number().int().min(1).max(LIMITS.maxForMin), since: iso, at: iso,
  /** A same-host CI job (`lease run --ci`, plan fleet-lease-ci-cross-repo-holdback D1): written only as `true`, never `false`. */
  ci: z.literal(true).optional(),
}).passthrough();
const WaiterSchema = z.object({
  repoKey: hex(12), repo: label, by: name, since: iso, forMin: z.number().int().min(1).max(LIMITS.maxForMin),
  refusals: z.number().int().min(0), lastRefusal: iso.optional(), offeredAt: iso.optional(), note: note.optional(),
  episode: z.string().max(80).optional(),
  /** The `lease run` processes waiting in this entry (plan fleet-lease-orphan-waiters-and-priority D1); `pidless`: a request
   *  with no long-lived pid (a one-shot `acquire`, `lease wait`) also waits here, so the entry is never reaped for want of runners. */
  runners: z.array(RunnerSchema).max(LIMITS.maxRunners).optional(), pidless: z.boolean().optional(),
}).passthrough();
const TurnSchema = z.object({ repoKey: hex(12), repo: label, startedAt: iso, endsAt: iso, lastReleasedAt: iso.optional() }).passthrough();
const EventSchema = z.object({ at: iso, kind: z.enum(EVENT_KINDS), by: name, reason: note }).passthrough();
export const LeaseSchema = z.object({
  schemaVersion: z.literal(LEASE_SCHEMA_VERSION),
  heavy: HeavySchema.nullable(), windows: z.array(WindowSchema), peakHours: z.array(PeakSchema), events: z.array(EventSchema),
  journal: z.array(JournalSchema).optional(), waiters: z.array(WaiterSchema).optional(),
  turn: TurnSchema.optional(),
  // A repo's last session retired while it held the slot (debt a07cf3086bd5): applied when the slot frees. ADDITIVE.
  workGone: z.array(z.object({ repoKey: hex(12), at: iso, clearCi: z.boolean() }).passthrough()).optional(),
  // The second slot (plan fleet-lease-two-slots-and-idle-reclaim D1): ADDITIVE, so an older checkout preserves them unread.
  heavy2: HeavySchema.nullable().optional(), heavySlots: z.number().int().min(1).max(2).optional(), dormant: z.array(DormantSchema).optional(), slotFreedAt: iso.optional(), turnMin: z.number().int().min(LIMITS.minTurnMin).max(LIMITS.maxTurnMin).optional(),
}).passthrough();

export const emptyLease = () => ({ schemaVersion: LEASE_SCHEMA_VERSION, heavy: null, windows: [], peakHours: [], events: [] });

// ── Store ───────────────────────────────────────────────────────────────────

export const leasePaths = (dir) => ({ file: path.join(dir, LEASE_FILE), lock: path.join(dir, LEASE_LOCK) });

/**
 * Read the lease. Never throws for a bad file: the state says what it is.
 *  - `absent`: no file (an empty lease, nothing announced)
 *  - `ok`: `lease` is valid
 *  - `newer-version`: written by a newer fleet; read-only here
 *  - `unreadable`: a symbolic link, malformed JSON or a wrong shape; `reason` says which
 * @returns {{state: 'absent'|'ok'|'newer-version'|'unreadable', lease?: object, reason?: string, raw?: string}}
 */
export function readLease(dir) {
  const { file } = leasePaths(dir);
  // Ask about the DIRECTORY first: Windows reports ENOENT (not ENOTDIR) for a path under a file, which would read as
  // "nothing announced" (audit H4). A missing directory is a fresh machine; anything else that is not a directory is a broken store.
  try {
    if (!fs.statSync(dir).isDirectory()) return { state: 'unreadable', reason: `${dir} is not a directory` };
  } catch (e) {
    if (e.code === 'ENOENT') return { state: 'absent', lease: emptyLease() };
    return { state: 'unreadable', reason: `cannot stat ${dir}: ${e.message}` };
  }
  let st;
  try { st = fs.lstatSync(file); } catch (e) {
    // Only a missing file is an absent lease. ENOTDIR means a path component is a FILE (FLEET_MACHINE_DIR points at one):
    // that is a broken store, never "nothing announced" (audit H4).
    if (e.code === 'ENOENT') return { state: 'absent', lease: emptyLease() };
    return { state: 'unreadable', reason: `cannot stat ${file}: ${e.code === 'ENOTDIR' ? 'a parent of it is not a directory' : e.message}` };
  }
  if (st.isSymbolicLink()) return { state: 'unreadable', reason: `${file} is a symbolic link; it is not followed` };
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'unreadable', reason: `cannot read ${file}: ${e.message}` }; }
  let json;
  try { json = JSON.parse(raw); } catch (e) { return { state: 'unreadable', reason: `malformed JSON (${e.message})`, raw }; }
  if (json && typeof json === 'object' && Number.isInteger(json.schemaVersion) && json.schemaVersion > LEASE_SCHEMA_VERSION) {
    return { state: 'newer-version', reason: `schemaVersion ${json.schemaVersion} is newer than this checkout understands (${LEASE_SCHEMA_VERSION})` };
  }
  const parsed = LeaseSchema.safeParse(json);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { state: 'unreadable', reason: `invalid lease (${i.path.join('.') || '(root)'}: ${i.message})`, raw };
  }
  return { state: 'ok', lease: parsed.data };
}

/** Validate then publish by atomic rename. A symlink at the path is never replaced through. */
export function writeLease(dir, lease) {
  const checked = LeaseSchema.parse(lease);
  const { file } = leasePaths(dir);
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new LeaseConfigError(`${file} is a symbolic link; it is not written through`);
  } catch (e) { if (e instanceof LeaseConfigError) throw e; }
  atomicWriteFileSync(file, `${JSON.stringify(checked, null, 2)}\n`);
  return checked;
}


/**
 * One read-decide-write under `lease.lock`. `fn(read)` returns `{value, write?}`; when `write` is a lease it is
 * validated and published. Returns `{ok:true,value}` or `{ok:false,reason:'lock-contention'}`.
 */
export function transactLease(dir, fn, { maxWaitMs = 10_000 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const { lock } = leasePaths(dir);
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const res = withFileLockSync(lock, { attempts: 3 }, () => {
      const out = fn(readLease(dir));
      if (out.write) writeLease(dir, out.write);
      return out.value;
    });
    if (res.ok) return res;
    if (Date.now() >= deadline) return { ok: false, reason: 'lock-contention' };
    sleepSync(15 + Math.floor(Math.random() * 35));
  }
}

// ── Time ────────────────────────────────────────────────────────────────────

/** An ISO UTC time, or `+<N>m` relative to `now`. Null when it is neither. */
export function parseWhen(text, now) {
  const s = String(text ?? '').trim();
  const rel = /^\+(\d{1,6})m$/.exec(s);
  if (rel) return new Date(now.getTime() + Number(rel[1]) * MIN);
  if (iso.safeParse(s).success) return new Date(s);
  return null;
}

export const ms = (s) => Date.parse(s);
export const hhmmOf = (d) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`;

// ── Heavy slot ──────────────────────────────────────────────────────────────

export const sameIdentity = (h, id) => h.repoKey === id.repoKey && h.holder === id.holder;

/**
 * What state is the slot in, and — when it has expired — can anyone prove its process is gone?
 * @param {object|null} heavy
 * @param {Date} now
 * @param {{scope: string, isPidAlive: (pid: number) => boolean}} probe
 * @returns {{state: 'free'}|{state: 'held', expiresAt: string}|{state: 'expired', verdict: 'pid-alive'|'pid-dead'|'unverifiable', reason: string}}
 */
export function classifyHeavy(heavy, now, probe) {
  if (!heavy) return { state: 'free' };
  if (now.getTime() < ms(heavy.expiresAt)) return { state: 'held', expiresAt: heavy.expiresAt };
  if (heavy.pid === undefined) return { state: 'expired', verdict: 'unverifiable', reason: 'no pid was recorded, so nothing can show the job stopped' };
  if (heavy.scope !== probe.scope) {
    return { state: 'expired', verdict: 'unverifiable', reason: `its pid ${heavy.pid} belongs to ${heavy.scope}, not this process scope (${probe.scope})` };
  }
  return probe.isPidAlive(heavy.pid)
    ? { state: 'expired', verdict: 'pid-alive', reason: `the recorded pid ${heavy.pid} is still running` }
    : { state: 'expired', verdict: 'pid-dead', reason: `the recorded pid ${heavy.pid} is no longer running` };
}

/**
 * The environment evidence every decision and settle receives: the pid scope, a pid probe, and `ciRunning(now)` - the honoured
 * same-host CI markers (plan fleet-lease-ci-running-marker D4/D5). None here: `withCiMarkers` (lease-ci-marker.mjs) adds the
 * reader where a caller knows the lease directory.
 */
export const defaultProbe = () => ({ scope: currentScope(), isPidAlive, ciRunning: () => [] });
/** The honoured CI markers a probe reports; a probe built without `ciRunning` (a test's literal) reports none. */
export const ciRunningOf = (probe, now) => (typeof probe?.ciRunning === 'function' ? probe.ciRunning(now) : []);
/**
 * The host-load assessment a probe carries when the host was measured BUSY before this decision (plan
 * fleet-lease-host-load-aware §2.2), else null. Measured outside the lease transaction and attached by the caller.
 */
export const hostBusyOf = (probe) => (probe?.hostBusy?.verdict === 'busy' ? probe.hostBusy : null);

/**
 * The evidence that a recorded process is gone: its pid, in THIS process scope, is dead. Another scope's pid cannot be probed,
 * so it is never proved gone here. Shared by waiting runners (`reapRunners`) and CI markers (`lease-ci-marker.mjs`).
 */
export const provedGone = (rec, probe) => rec.scope === probe.scope && !probe.isPidAlive(rec.pid);

export const refuse = (code, reason) => ({ ok: false, code, reason });
/** Every generated event text goes through here: it can never exceed the schema's limit and turn a decision into a write error. */
export const clip = (s) => String(s).slice(0, LIMITS.noteMax);
const labelOk = (s) => typeof s === 'string' && s.length >= 1 && s.length <= 80 && NO_CONTROL.test(s);
/** The identity strings a request carries must fit the record (audit H2). */
export const badIdentity = (req) => (labelOk(req.identity?.holder) && (req.repo === undefined || labelOk(req.repo)) ? null
  : refuse('bad-request', 'the session id (--id or the branch name) and the repo label must each be 1 to 80 characters with no control characters'));
export const checkNote = (n) => (n === undefined || (typeof n === 'string' && n.length <= LIMITS.noteMax && NO_CONTROL.test(n)));

/** Append an event to the ring: the newest `maxEvents` are kept. */
export function appendEvent(lease, ev) {
  return { ...lease, events: [...lease.events, ev].slice(-LIMITS.maxEvents) };
}

// ── Journal and waiters (plan fleet-lease-turns-and-journal D3, D3b) ────────

/** Append to the journal ring: the newest `maxJournal` entries are kept. */
export function appendJournal(lease, entry) {
  return { ...lease, journal: [...(lease.journal ?? []), entry].slice(-LIMITS.maxJournal) };
}
export const byOf = (req) => `${req.identity.holder}@${req.repo}`;
export const jentry = (now, kind, req, extra = {}) => ({ at: now.toISOString(), kind, by: byOf(req), repoKey: req.identity.repoKey, ...extra });
/** The id of a wait episode: stored on the waiter (unique even for two episodes opened in the same instant). */
export const episodeOf = (w) => w.episode ?? `${w.repoKey}@${w.since}`;
export const waitEndedEntry = (w, reason, now, by) => ({
  at: now.toISOString(), kind: 'wait-ended', by, repoKey: w.repoKey, episode: episodeOf(w), reason, refusals: w.refusals,
  ...(w.lastRefusal ? { lastRefusal: w.lastRefusal } : {}),
});

/** End a repo's wait episode (served, cancelled, expired): drop the entry and journal why. A no-op when it is not waiting. */
export function endWait(lease, repoKey, reason, now, by) {
  const w = (lease.waiters ?? []).find((x) => x.repoKey === repoKey);
  if (!w) return lease;
  return appendJournal({ ...lease, waiters: lease.waiters.filter((x) => x !== w) }, waitEndedEntry(w, reason, now, by));
}

/** A fresh episode id for `repoKey` at `stamp0`, distinct from every id the journal already holds. */
export function uniqueEpisode(lease, repoKey, stamp0) {
  let episode = `${repoKey}@${stamp0}`;
  for (let n = 2; (lease.journal ?? []).some((e) => e.episode === episode); n += 1) episode = `${repoKey}@${stamp0}#${n}`;
  return episode;
}

/**
 * Open (or join) this repo's wait episode. One entry per REPO, because turns are per repo; a refusal by any of its
 * sessions bumps the count and never grows the journal. When the list is full nothing is evicted: `queued:false`.
 */
export function openWait(lease, req, { forMin, opener, refusal, now, scope }) {
  const waiters = lease.waiters ?? [];
  const cur = waiters.find((w) => w.repoKey === req.identity.repoKey);
  const stamp0 = now.toISOString();
  if (cur) {
    const touched = withRunner(cur, req, { forMin, now, scope, joined: true });
    if (opener !== 'refusal') {
      if (touched === cur) return { lease, queued: true, opened: false, waiter: cur };
      return { lease: { ...lease, waiters: waiters.map((x) => (x === cur ? touched : x)) }, queued: true, opened: false, waiter: touched };
    }
    const w = { ...touched, refusals: cur.refusals + 1, lastRefusal: stamp0 };
    return { lease: { ...lease, waiters: waiters.map((x) => (x === cur ? w : x)) }, queued: true, opened: false, waiter: w };
  }
  if (waiters.length >= LIMITS.maxWaiters) return { lease, queued: false, full: true };
  // Unique per episode: a clock that has not advanced (a pinned test clock, two calls in one millisecond) must not give a new
  // episode the id of one the journal already closed - found by the interleaving test, seed 11.
  const episode = uniqueEpisode(lease, req.identity.repoKey, stamp0);
  const w = withRunner({
    repoKey: req.identity.repoKey, repo: req.repo, by: byOf(req), since: stamp0, forMin, episode,
    refusals: opener === 'refusal' ? 1 : 0, ...(opener === 'refusal' ? { lastRefusal: stamp0 } : {}),
    ...(req.note !== undefined ? { note: req.note } : {}),
  }, req, { forMin, now, scope });
  const entry = jentry(now, 'waiting', req, { episode: episodeOf(w), opener, ...(refusal ? { refusal } : {}), job: { forMin } });
  return { lease: appendJournal({ ...lease, waiters: [...waiters, w] }, entry), queued: true, opened: true, waiter: w };
}

// ── Waiting runners (plan fleet-lease-orphan-waiters-and-priority D1, D2) ──

/** Is `req` a `lease run` process (exclusive, with its own long-lived pid) - the only request whose waiting can be proved over? */
export const isRunnerRequest = (req) => req.exclusive === true && Number.isInteger(req.pid) && req.pid > 0;

/** One runner is one PROCESS: two runs may share a holder (the same `--id`), never a pid within one process scope (audit R3 H1). */
export const sameRunner = (r, holder, pid, scope) => r.holder === holder && r.pid === pid && (scope === undefined || r.scope === scope);

/**
 * Did a request that is NOT a runner of this version refuse after every recorded runner last polled? An older checkout bumps
 * `lastRefusal` but neither `runners` nor `pidless`, so this is the only trace that it still waits (audit R1 M1, R2 H1, R4 H1).
 */
const foreignRefusal = (w) => (w.runners?.length ?? 0) > 0 && w.lastRefusal !== undefined && ms(w.lastRefusal) > Math.max(...w.runners.map((x) => ms(x.at)));

/**
 * Record who waits in `w`: a runner request upserts its runner by (holder, pid), refreshing `at`; any other request marks the
 * entry `pidless`, because nothing can ever show that one gone. Returns the SAME waiter when nothing changed.
 * Conservative wherever it cannot tell (audit R1 H2/H3): joining an existing entry that carries no `runners` at all (opened by
 * a pid-less request, or by an older checkout) marks it `pidless`; at capacity the stalest runner of rank at most the new
 * one's makes room (a train is never evicted for a targeted run), and when every runner outranks it the new run is not
 * recorded; either way the entry turns `pidless` - never reaped for want of a runner it could not keep recorded.
 */
export function withRunner(w, req, { forMin, now, scope, joined = false }) {
  // An older checkout's refusal newer than every recorded poll would be overwritten by this one: keep it as `pidless` (audit R2 H1).
  const foreign = joined && foreignRefusal(w);
  const legacy = (joined && w.runners === undefined && !w.pidless) || foreign;
  if (!isRunnerRequest(req)) return w.pidless ? w : { ...w, pidless: true };
  const stamp = now.toISOString();
  const list = w.runners ?? [];
  const prev = list.find((x) => sameRunner(x, req.identity.holder, req.pid, scope));
  const r = { holder: req.identity.holder, pid: req.pid, scope: scope ?? 'unknown', priority: req.priority ?? 'normal', forMin, since: prev?.since ?? stamp, at: stamp, ...(req.ci === true ? { ci: true } : {}) };
  let others = list.filter((x) => x !== prev);
  if (others.length >= LIMITS.maxRunners) {
    // A CI job's runner is what holds other repos back and its `since` is its place among CI jobs (plan
    // fleet-lease-ci-cross-repo-holdback D7): it is never evicted, and a CI run may evict ANY non-CI runner (whatever its
    // priority: priority orders runs inside one repo, CI outranks it). An entry full of CI runners records no further run.
    const evictable = others.filter((x) => !x.ci && (r.ci || rankOf(x.priority) <= rankOf(r.priority))).sort((a, b) => ms(a.at) - ms(b.at))[0];
    if (!evictable) return { ...w, runners: others, pidless: true };
    // The evicted run still waits, unrecorded: the entry must not be reaped for want of it (audit R2 H2).
    return { ...w, runners: [...others.filter((x) => x !== evictable), r], pidless: true };
  }
  return { ...w, runners: [...others, r], ...(legacy ? { pidless: true } : {}) };
}

/**
 * Drop the runners that are gone - a pid in THIS scope that is dead (the `classifyHeavy` evidence rule), or no poll for
 * `runnerStaleMs` - and end the episode of an entry whose runners all went and that no pid-less request shares
 * (`wait-ended`, `abandoned`): a killed `lease run` no longer holds its repo's place in the queue for 12 hours.
 * Returns the SAME lease when nothing changed.
 */
export function reapRunners(lease, now, probe) {
  const waiters = lease.waiters ?? [];
  if (!waiters.some((w) => w.runners?.length)) return lease;
  const gone = (r) => now.getTime() - ms(r.at) > LIMITS.runnerStaleMs || provedGone(r, probe);
  let next = lease;
  for (const w of waiters) {
    if (!w.runners?.length) continue;
    const live = w.runners.filter((r) => !gone(r));
    if (live.length === w.runners.length) continue;
    // A refusal newer than every runner's last poll came from a request that is not a runner of this version (an older
    // checkout bumps `lastRefusal` but neither `runners` nor `pidless`): it still waits, so the entry is kept (audit R1 M1).
    const foreign = foreignRefusal(w);
    if (live.length === 0 && !w.pidless && !foreign) {
      next = appendJournal({ ...next, waiters: next.waiters.filter((x) => x.repoKey !== w.repoKey) }, waitEndedEntry(w, 'abandoned', now, 'settle'));
    } else {
      // The foreign evidence is persisted: once the runners are gone nothing else would remember it (audit R3 H3).
      next = { ...next, waiters: next.waiters.map((x) => (x.repoKey === w.repoKey ? { ...w, runners: live, ...(foreign ? { pidless: true } : {}) } : x)) };
    }
  }
  return next;
}

/**
 * A runner stops waiting. Its runner leaves the entry either way. `keepPlace` (it gave up at its `--wait` deadline, or on a
 * refusal waiting cannot fix): the repo keeps its place exactly as a refused one-shot `acquire` does - the entry turns
 * `pidless`, and the caller is told it is queued. Otherwise (a stop signal, its launcher gone) the episode ends (`cancelled`)
 * when no other runner and no pid-less request is left in it. A no-op when it is not waiting. Never touches the slot.
 */
export function withdrawRunner(lease, req, now, { keepPlace = false, scope } = {}) {
  const w = (lease.waiters ?? []).find((x) => x.repoKey === req.identity.repoKey);
  if (!w || !(w.runners ?? []).some((r) => sameRunner(r, req.identity.holder, req.pid, scope))) return lease;
  const live = w.runners.filter((r) => !sameRunner(r, req.identity.holder, req.pid, scope));
  const keep = keepPlace || foreignRefusal(w);
  if (live.length === 0 && !w.pidless && !keep) return endWait(lease, w.repoKey, 'cancelled', now, byOf(req));
  return { ...lease, waiters: lease.waiters.map((x) => (x === w ? { ...w, runners: live, ...(keep ? { pidless: true } : {}) } : x)) };
}

/**
 * A refusal that is not absorbed by a wait episode (announce, a full queue): journalled, and consecutive identical
 * ones (same session, op, code) bump `n` and `lastAt` on the last entry instead of growing the ring.
 */
export function journalRefusal(lease, req, op, code, now, extra = {}) {
  const j = lease.journal ?? [];
  const last = j[j.length - 1];
  const by = byOf(req);
  if (last && last.kind === 'refused' && last.repoKey === req.identity.repoKey && last.by === by && last.refusal?.op === op && last.refusal?.code === code) {
    return { ...lease, journal: [...j.slice(0, -1), { ...last, n: (last.n ?? 1) + 1, lastAt: now.toISOString() }] };
  }
  return appendJournal(lease, jentry(now, 'refused', req, { refusal: { op, code }, ...extra }));
}

/** Drop windows that ended more than `pruneAfterMs` ago. */
export const pruneWindows = (lease, now) => ({ ...lease, windows: lease.windows.filter((w) => now.getTime() - ms(w.until) <= LIMITS.pruneAfterMs) });

/** Gaps of `w` that apply to `repoKey`: open ones (no `toRepoKey`) and ones named for it. */
const gapsFor = (w, repoKey) => (w.gaps ?? []).filter((g) => !g.toRepoKey || g.toRepoKey === repoKey);

/**
 * The announced windows of OTHER repos that overlap `[now, end)` and are NOT covered by a granted gap: a gap that
 * applies to `repoKey` (open, or named for it) and contains the whole request lets it through.
 */
export function conflictingWindows(lease, repoKey, now, end) {
  return lease.windows.filter((w) => w.repoKey !== repoKey && ms(w.from) < end.getTime() && ms(w.until) > now.getTime()
    && !gapsFor(w, repoKey).some((g) => ms(g.from) <= now.getTime() && ms(g.until) >= end.getTime()));
}

/** True when `[now, end)` overlaps another repo's window ONLY because a gap NAMED for `repoKey` lets it through. */
export function usesNamedGap(lease, repoKey, now, end) {
  const covered = lease.windows.filter((w) => w.repoKey !== repoKey && ms(w.from) < end.getTime() && ms(w.until) > now.getTime()
    && gapsFor(w, repoKey).some((g) => ms(g.from) <= now.getTime() && ms(g.until) >= end.getTime()));
  return covered.some((w) => gapsFor(w, repoKey).some((g) => g.toRepoKey === repoKey && ms(g.from) <= now.getTime() && ms(g.until) >= end.getTime()));
}

/**
 * The repoKey a display label names, among repos this lease has seen (the slot, windows, waiters and journal windows).
 * A label is display-only, so more than one key for a label is ambiguous and none is unknown - never a guess.
 * @returns {{key: string, repo: string}|{error: 'none'|'ambiguous'}}
 */
export function resolveRepoLabel(lease, label0) {
  const seen = new Map();
  const add = (key, repo) => { if (key && repo === label0) seen.set(key, repo); };
  for (const h of [lease.heavy, lease.heavy2, ...(lease.dormant ?? [])]) if (h) add(h.repoKey, h.repo);
  for (const w of lease.windows) add(w.repoKey, w.repo);
  for (const w of lease.waiters ?? []) add(w.repoKey, w.repo);
  // A journal entry's repoKey is the ACTOR. It names the window's repo only when actor and owner are the same repo: an
  // announce, a grant, or a clear of the actor's OWN window - never another repo's window that the actor cleared.
  for (const e of lease.journal ?? []) {
    const own = e.kind === 'announced' || e.kind === 'gap-granted' || (e.kind === 'window-cleared' && e.ownRepo === true);
    if (own && e.window?.repo) add(e.repoKey, e.window.repo);
  }
  if (seen.size === 0) return { error: 'none' };
  if (seen.size > 1) return { error: 'ambiguous' };
  const [[key, repo]] = [...seen];
  return { key, repo };
}

/**
 * Could `id` take the slot for `forMin` minutes right now, ignoring the turn rule? SIDE-EFFECT FREE by construction:
 * it reads windows (gaps counted) and the slot and returns a verdict; it never settles, queues or journals. Offer, lapse
 * and admission all ask THIS, so there is one admission policy and no cycle between settling and deciding.
 * @returns {{ok: true} | {ok: false, code: 'window'|'held'|'expired-pid-alive'|'unverifiable', reason: string}}
 */
export function admissionCheck(lease, id, forMin, now, probe) {
  const end = new Date(now.getTime() + forMin * MIN);
  const blocking = conflictingWindows(lease, id.repoKey, now, end);
  if (blocking.length) {
    const w = blocking[0];
    const usable = lease.windows.flatMap((x) => (x.repoKey === id.repoKey ? [] : gapsFor(x, id.repoKey)))
      .filter((g) => ms(g.from) <= now.getTime() && ms(g.until) > now.getTime()).map((g) => ms(g.until));
    const gap = usable.length ? `; a gap is granted to you until ${hhmmOf(new Date(Math.max(...usable)))} - shorten --for to end by then` : '';
    return { ok: false, code: 'window', reason: `another repo announced a ${w.kind} window (${w.repo}, ${w.from} to ${w.until}${w.note ? `: ${w.note}` : ''}) that overlaps the requested ${forMin} minutes; shorten --for to end before ${w.from}, or wait${gap}` };
  }
  const cur = lease.heavy;
  if (cur && !sameIdentity(cur, id)) {
    const cls = classifyHeavy(cur, now, probe);
    if (cls.state === 'held') return { ok: false, code: 'held', reason: `held by ${cur.holder} (${cur.repo}) for ${cur.kind} until ${cur.expiresAt}` };
    if (cls.verdict === 'pid-alive') return { ok: false, code: 'expired-pid-alive', reason: `the lease of ${cur.holder} (${cur.repo}) expired at ${cur.expiresAt}, but ${cls.reason}; it cannot be granted` };
    if (cls.verdict === 'unverifiable') return { ok: false, code: 'unverifiable', reason: `the lease of ${cur.holder} (${cur.repo}) expired at ${cur.expiresAt} but ${cls.reason}; if a person has confirmed the job is gone: release --force --reason "<why>"` };
  }
  return { ok: true };
}
