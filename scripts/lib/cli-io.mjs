/**
 * @fileoverview Shared CLI / I/O micro-helpers.
 *
 * These one-liners were independently copy-pasted across many scripts
 * (the `arch:duplicates` detector flagged them). Consolidated here so
 * there is a single source of truth — DRY without ceremony.
 *
 * @module scripts/lib/cli-io
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from './child-process.mjs';

/**
 * Write a JSON object to stdout followed by a newline. The standard
 * machine-readable output line for the repo's CLIs (stderr stays free
 * for human progress logging).
 *
 * **`ok:false` sets a non-zero exit code** (cross-skill-command-registry §2b
 * F4, 2026-08-12). This was a bare `stdout.write` with no exit coupling at all,
 * so a CLI could report a failure in its envelope and still exit 0 — and a
 * caller that checks `$?` (every shell script, every CI step, the pre-push
 * hook) would read that as success. Measured across the 124 captured
 * cross-skill invocations before the coupling landed: 13 emitted `ok:false` at
 * exit 0. F2 and F3 took that to 0, which is what makes this enforceable
 * rather than aspirational — the ordering is load-bearing, since coupling
 * first would have failed CI on paths that were *correctly* reporting a
 * failure and merely had the wrong exit code.
 *
 * `process.exitCode ||= 1` never LOWERS an already-set code: a CLI that has
 * chosen a specific exit (2 for argv errors, 6 for strict-selector violations)
 * keeps it. Nothing here calls `process.exit` — the process still ends on its
 * own terms.
 *
 * **The opt-out is a declaration, not a flag to reach for.** `{softFail:true,
 * reason}` requires a written reason for the same purpose the registry's
 * `softFail` serves: an exemption that has to be justified in place is a claim
 * a reader can check, and a bare boolean is a silencer. Use it only where
 * `ok:false` is genuinely not a process failure.
 *
 * @param {unknown} obj
 * @param {{softFail?: boolean, reason?: string}} [opts]
 */
export function emit(obj, opts = {}) {
  // `JSON.stringify(undefined)` returns the VALUE undefined, so the old
  // `JSON.stringify(obj) + '\n'` wrote the literal string "undefined\n" to
  // stdout — invalid JSON on the one channel that is contractually
  // machine-readable, and silent. Same for a value whose `toJSON` returns
  // undefined. Refusing is the only honest option: a consumer parsing stdout
  // cannot recover from it, and writing nothing would look like a command that
  // produced no output.
  const line = JSON.stringify(obj);
  if (line === undefined) {
    throw new TypeError(
      'emit() was given a value that does not serialise to JSON (undefined, a function, or a symbol). '
      + 'stdout is the machine-readable channel — writing "undefined" there is invalid JSON a consumer cannot parse.',
    );
  }
  const failing = Boolean(obj) && typeof obj === 'object' && obj.ok === false;
  // Validated BEFORE the write, like the `undefined` check above. The reason
  // check used to sit after `process.stdout.write`, so a refusal arrived with the
  // failure envelope already on the machine channel — a caller that caught the
  // throw and emitted its own envelope put two JSON values on one stdout.
  // (ledger 25a36d16, executed 2026-10-03.)
  if (failing && opts.softFail === true) {
    // A non-empty STRING, not any truthy value: `{}`, `[]` and `'   '` all
    // pass a bare `!opts.reason` while explaining nothing, which is the
    // silencer this requirement exists to prevent.
    if (typeof opts.reason !== 'string' || !opts.reason.trim()) {
      throw new Error(
        'emit({ok:false}, {softFail:true}) requires a written `reason` — an unexplained '
        + 'exemption from the exit-code coupling is exactly the silence §2b F4 removes.',
      );
    }
  }
  process.stdout.write(`${line}\n`);
  if (failing && opts.softFail !== true) process.exitCode ||= 1;
}

/**
 * Create a directory recursively, tolerating a pre-existing path.
 * @param {string} dir
 */
export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    // Recursive mkdir succeeds on an existing directory, so EEXIST means something else occupies the path.
    if (err.code !== 'EEXIST' || !fs.statSync(dir).isDirectory()) throw err;
  }
}

/**
 * SHA-256 of a buffer/string, hex, truncated. Default 12 chars — enough
 * to make collisions negligible for content-identity use (skill-copy
 * sync, audit-ref sync).
 * @param {import('node:crypto').BinaryLike} buf
 * @param {number} [len=12]
 * @returns {string}
 */
export function sha(buf, len = 12) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, len);
}

/**
 * True for a plain `{}`-shaped object — not `null`, not an array. Consolidated
 * here (arch:drift duplication cleanup) — `dependency-identity.mjs` and
 * `installed-tree-identity.mjs` each had their own identical copy; neither
 * module already depended on the other, so this lands beside the rest of
 * this file's small, dependency-free cross-cutting helpers instead of
 * inventing a one-off shared file for two equally-weighted siblings.
 */
export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Run `git` and return trimmed stdout, or THROW with `git`'s own stderr.
 * Consolidated here (arch:drift duplication cleanup) — `install.mjs` and
 * `pinned-worktree/manage.mjs` each had their own identical copy.
 * Deliberately throw-based, unlike `vcs.mjs`'s structured `{ok, ...}`
 * contract: both callers are one-shot CLI flows where a git failure should
 * just abort the run, not a library seam another module recovers from.
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
export function execGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

/**
 * Value of a `--flag` from `process.argv`, or `dflt` when absent.
 *
 * Guards against swallowing a FOLLOWING flag as this option's value (e.g.
 * `--out --json` — a missing value immediately followed by a real flag):
 * without the `startsWith('--')` check, `--json` would silently become
 * `--out`'s value and the actual `--json` flag would vanish (found live in
 * tiered-shadow-report.mjs, Gemini final-review fix 2026-07-13).
 *
 * Consolidated from THREE independently-written copies across scripts/*.mjs
 * (flagged by `arch:duplicates`) that differed only in whether they had this
 * guard. Verified safe to unify to the guarded behaviour everywhere: none of
 * the merged call sites ever expects a flag value that itself starts with
 * `--`, so the guard is a strict safety improvement with no observable
 * change for any existing caller (arch-drift-duplication-cleanup plan).
 *
 * @param {string} name
 * @param {string|null} [dflt=null]
 * @returns {string|null}
 */
export function argOption(name, dflt = null) {
  // `--name=value` as well as `--name value`. The two halves of this seam
  // DISAGREED until 2026-08-12: `assertKnownFlags` explicitly accepts the `=`
  // form (it validates the name half), so `--limit=10` passed the guard and
  // then landed here, where `indexOf('--limit')` found nothing and the DEFAULT
  // was returned. Accepted, validated, and silently dropped — the
  // accepted-and-inert class `cli:flags:gate` exists to catch, one layer below
  // the gate. Found by the consolidated Gemini gate and confirmed by executing
  // it, not by reading.
  // LAST occurrence wins — see hasFlag. A wrapper appending an override to an
  // inherited argument list is the case that makes first-wins surprising.
  // Stops at the POSIX `--` terminator, matching the cross-skill dispatcher's
  // flagRegion. The two DISAGREED, which is the same validated-vs-consumed
  // drift Cluster D fixed inside the dispatcher: a literal `--limit` after
  // `--` is a positional, and reading it as a flag is how a value meant for a
  // sub-command gets consumed by its wrapper.
  const stop = process.argv.indexOf('--');
  const region = stop < 0 ? process.argv : process.argv.slice(0, stop);
  let found;
  for (let i = 0; i < region.length; i++) {
    const a = region[i];
    if (a.startsWith(`--${name}=`)) found = a.slice(name.length + 3);
    else if (a === `--${name}`) {
      const next = region[i + 1];
      if (next !== undefined && !next.startsWith('--')) found = next;
    }
  }
  return found !== undefined ? found : dflt;
}

/**
 * Read a `--flag value` pair out of an explicit `argv` array (not
 * `process.argv` ambiently — that's `argOption`). Consolidated here
 * (arch:drift duplication cleanup) — `remediation-reconcile.mjs` and
 * `semantic-suppress.mjs` each had their own identical copy. Deliberately
 * NOT merged into `argOption`: callers here pass `name` WITH its `--`
 * prefix already included (`arg(argv, '--cap', ...)`), and neither caller
 * needs `argOption`'s `--name=value` / `--` terminator handling — this is
 * a pure extraction, not a behavior change for either existing call site.
 * @param {string[]} argv
 * @param {string} name flag including its leading `--`
 * @param {string|null} [dflt=null]
 * @returns {string|null}
 */
export function arg(argv, name, dflt = null) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : dflt;
}

/** `--name=<v>` spellings `hasFlag` accepts (compared lower-cased, NOT trimmed). */
const BOOL_TRUTHY = ['true', '1', 'yes', 'on'];
const BOOL_FALSY = ['false', '0', 'no', 'off', ''];

/**
 * Read a `--flag value` pair out of an explicit `argv`, treating a flag that is
 * present WITHOUT a usable value as an invocation error. Returns `null` when the
 * flag is absent altogether.
 *
 * A terminal `--oracle`, or one whose "value" is really the next flag
 * (`--oracle --json`), must not read as an absent option: `argv[idx + 1]` is
 * `undefined` there, indistinguishable from "no --oracle at all", which made an
 * intended oracle-gated run execute as an ungated scan that exits 0 (audit-code
 * R1/M7). Distinct from `arg()` (no guard, returns the next token verbatim) and
 * `argOption()` (guarded, but silently falls back to the default instead of
 * failing). Consolidated here (arch:drift duplication cleanup) —
 * `event-wiring-scan.mjs` and `event-wiring-lifecycle.mjs` each had an
 * identical copy.
 * @param {string[]} argv
 * @param {string} flag flag including its leading `--`
 * @param {string} cli CLI name for the error message
 * @returns {string|null}
 */
export function requiredFlagValue(argv, flag, cli) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  const value = argv[idx + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${cli}: ${flag} requires a value`);
  }
  return value;
}

/**
 * Whether a bare `--flag` is present anywhere in `process.argv`.
 *
 * @param {string} name
 * @param {{short?: string}} [opts] a single-dash alias (e.g. `-h` for `help`)
 *   checked in the same `--`-terminated region — see below for why this
 *   can't just be a second `args.includes('-h')` at the call site.
 * @returns {boolean}
 * @throws {ArgvError} for a `--name=<v>` whose value is in neither the truthy
 *   (`true|1|yes|on`) nor the falsy (`false|0|no|off|''`) set.
 */
export function hasFlag(name, { short } = {}) {
  // `--name=<v>` is honoured for the same reason argOption had to learn it:
  // assertKnownFlags accepts the `=` form, so a boolean written that way would
  // otherwise be accepted and inert. The explicit falsy spellings mean OFF —
  // `--dry-run=false` reading as "dry-run enabled" is the one interpretation
  // nobody expects.
  //
  // The value set is CLOSED, both ways. Only the falsy side was enumerated, so
  // every other value — `fasle`, `nope`, `n`, `" false"` — read as ON, and
  // `defect-harvest --apply=fasle` ENABLED a write: accepted-and-inverted, one
  // transposed letter from the opposite of what was asked (ledger 77cee58d,
  // executed 2026-10-03). A value in neither set throws ArgvError. EVERY
  // pre-terminator occurrence is classified, not only the last: a wrapper
  // appending `--x=false` must not be able to launder an inherited typo.
  //
  // LAST occurrence wins, which is the standard CLI convention and what a
  // wrapper script relies on when it appends an override to an inherited
  // argument list. The first cut returned true for a bare `--name` found
  // ANYWHERE, so a later `--name=false` was silently ignored — an override that
  // validates and does nothing, which is the very class this seam was being
  // fixed for.
  // Stops at the POSIX `--` terminator, matching the cross-skill dispatcher's
  // flagRegion. The two DISAGREED, which is the same validated-vs-consumed
  // drift Cluster D fixed inside the dispatcher: a literal `--limit` after
  // `--` is a positional, and reading it as a flag is how a value meant for a
  // sub-command gets consumed by its wrapper.
  //
  // `short` exists because several `--help`/`-h` call sites read the short form
  // via a bare `args.includes('-h')` alongside this function — the very
  // pre-`--`-terminator bug this file exists to fix, just for the one-letter
  // spelling instead of the long one. Folding it in here means there is exactly
  // one place that decides where flags end.
  const stop = process.argv.indexOf('--');
  const region = stop < 0 ? process.argv : process.argv.slice(0, stop);
  let present = false;
  for (const a of region) {
    if (a === `--${name}`) present = true;
    else if (a.startsWith(`--${name}=`)) {
      const raw = a.slice(name.length + 3);
      const v = raw.toLowerCase();
      if (BOOL_TRUTHY.includes(v)) present = true;
      else if (BOOL_FALSY.includes(v)) present = false;
      else {
        throw new ArgvError(
          `--${name}=${raw}: "${raw}" is not a boolean. Accepted: ${BOOL_TRUTHY.join(', ')} (on) or `
          + `${BOOL_FALSY.filter(Boolean).join(', ')} or empty (off), case-insensitive. Refusing to guess — `
          + 'a mistyped value on a mutating flag would otherwise read as ON.',
        );
      }
    } else if (short && a === `-${short}`) present = true;
  }
  return present;
}

/**
 * Write a message to stderr with a trailing newline — the standard
 * human-progress logging line for the repo's CLIs (stdout stays free for
 * machine-readable JSON via `emit`).
 * @param {string} msg
 */
/**
 * `1234` → `1.2s`, `188` → `188ms`. The shared duration formatter for CLI
 * output.
 *
 * Lives here rather than beside its first caller because its second caller
 * (`db-suites-gate.mjs`) would otherwise have had to import
 * `db-test-container.mjs` — a module that pulls in the `pg` driver — purely for
 * a formatter, and would have inverted the dependency: the gate is a thin
 * wrapper AROUND that script, not a consumer of its internals. Two copies of a
 * one-line formatter is the other wrong answer.
 *
 * @param {number} ms
 * @returns {string}
 */
export function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

/** A 0..1 share as a one-decimal percentage; `n/a` when unmeasured (null/undefined), never 0%. */
export const fmtPct = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

/**
 * Escape a string for use as a literal inside a `RegExp`. Consolidated here
 * (round-2 audit, `[Duplication]`) — `env-setting.mjs` and
 * `accepted-debt-check.mjs` each had their own copy of this exact one-liner.
 */
export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Best-effort error class name for a caught value. Consolidated here
 * (arch:drift duplication cleanup) — `check-accepted-debt.mjs`,
 * `debt-ledger-claims-check.mjs` and `accepted-debt-check.mjs` each had
 * their own copy of this exact one-liner.
 */
export function safeErrorClass(err) {
  return err?.constructor?.name || 'Error';
}

export function log(msg) {
  process.stderr.write(`${msg}\n`);
}

/**
 * Error thrown by CLI argv parsers. Carries `code: 'ARGV_ERROR'` so the
 * entry point can distinguish a usage mistake from a runtime failure.
 */
export class ArgvError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ARGV_ERROR';
    this.name = 'ArgvError';
  }
}

/**
 * Reject unknown `--flags` instead of ignoring them.
 *
 * **Why this exists** (2026-07-20): `symbol-index/refresh.mjs` parsed flags with
 * an if/else-if chain and no `else`, so an unrecognised flag was silently
 * dropped. `refresh.mjs --full --dry-run` — intended as a costing dry run —
 * discarded `--dry-run` and executed a **real full refresh against the live
 * store**. It was killed before publish, but it stranded a `running` row holding
 * the per-repo lock that blocks every subsequent refresh.
 *
 * The assumption behind that command was not careless: its sibling
 * `symbol-index/prune.mjs` **does** support `--dry-run`. A family where one
 * destructive CLI honours the flag and another silently ignores it fails in the
 * dangerous direction — the operator believes they asked for less work than they
 * got. Silence is the wrong default wherever the CLI mutates.
 *
 * Deliberately narrow: it validates flag NAMES only, not values, arity, or
 * combinations — those stay with each parser, which knows its own semantics.
 * Bare (non-`--`) positional arguments are ignored for the same reason.
 *
 * @param {string[]} argv        typically `process.argv`
 * @param {Iterable<string>} known  every accepted flag, INCLUDING `--x=y` forms
 * @param {{cli?: string, from?: number}} [opts] `from` defaults to 2 (skip node + script)
 * @throws {ArgvError} naming the offending flag and listing what is accepted
 */
export function assertKnownFlags(argv, known, { cli = 'cli', from = 2 } = {}) {
  const allowed = new Set(known);
  for (let i = from; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== 'string' || !a.startsWith('--')) continue;
    // `--` ends flag parsing by POSIX convention; everything after is positional.
    if (a === '--') break;
    // Accept `--flag=value` by checking the name half.
    const name = a.includes('=') ? a.slice(0, a.indexOf('=')) : a;
    if (allowed.has(name)) continue;
    throw new ArgvError(
      `${cli}: unknown flag "${name}". Accepted: ${[...allowed].sort().join(', ')}. `
      + 'Refusing to run rather than ignore it — an ignored flag on a mutating command '
      + 'silently does more than you asked for.',
    );
  }
}

/**
 * For a CLI that takes NO positional operands: everything after the POSIX `--`
 * terminator would be neither validated nor consumed, so refuse it instead of
 * discarding it — and never read it as a flag. Pair with `assertKnownFlags`,
 * which stops validating at the same boundary.
 *
 * @param {string[]} argv typically `process.argv`
 * @param {{cli?: string, hint?: string, from?: number}} [opts]
 * @throws {ArgvError}
 */
export function assertNoOperandsAfterTerminator(argv, { cli = 'cli', hint = '', from = 2 } = {}) {
  const stop = argv.indexOf('--', from);
  const trailing = stop < 0 ? [] : argv.slice(stop + 1);
  if (trailing.length === 0) return;
  throw new ArgvError(
    `${cli}: no positional operands are accepted, but ${trailing.length} token(s) follow "--" `
    + `(${JSON.stringify(trailing.slice(0, 3))}${trailing.length > 3 ? ', …' : ''}).${hint ? ` ${hint}` : ''}`,
  );
}

/** `--name=value` → `['--name', 'value']`; a bare token → `[token, null]`. */
export function splitInlineValue(token) {
  const eq = token.startsWith('--') ? token.indexOf('=') : -1;
  return eq < 0 ? [token, null] : [token.slice(0, eq), token.slice(eq + 1)];
}

// ── Termination ─────────────────────────────────────────────────────────────

/** Idempotence guard: `running` → `finishing` → `exited`. */
let _terminalState = 'running';

/**
 * Finish a one-shot CLI: drain stdout (bounded), then exit.
 *
 * WHY THIS IS NOT JUST `process.exit(code)`. Two failure modes, both observed in
 * this repo:
 *
 *  1. **Truncated output.** On Windows, `process.stdout` to a PIPE is async —
 *     which is what `npm run x`, `x | tee`, and a CI capture all are.
 *     `process.exit()` discards whatever has not flushed, so the tail of a
 *     report can vanish with no error anywhere.
 *  2. **The process outliving its work.** An SDK holding a keep-alive socket, a
 *     `pg` pool, or an un-closed readline keeps the event loop alive. A CLI
 *     whose only exit is a `process.exit()` on the happy path hangs on every
 *     path that misses it — a consumer reported exactly this against
 *     `azure:routes` on 2026-08-13.
 *
 * `gemini-review.mjs` already solved this for itself (its own `finishAndExit`,
 * whose docstring calls it "the hang this whole change exists to remove"). This
 * is that primitive, shared, so the next CLI does not have to rediscover it.
 *
 * The drain is RACED against a cap: a wedged or closed pipe must never
 * re-introduce the hang the drain exists to avoid.
 *
 * @param {number} code
 * @param {{drainCapMs?: number, stdout?: NodeJS.WriteStream}} [opts]
 * @returns {Promise<void>} never resolves in practice — the process exits
 */
export async function finishAndExit(code, { drainCapMs = 2000, stdout = process.stdout } = {}) {
  if (_terminalState !== 'running') return;   // a watchdog racing the happy path is a no-op
  _terminalState = 'finishing';
  try {
    if (stdout.writableLength > 0) {
      const { once } = await import('node:events');
      let capTimer;
      const cap = new Promise((r) => { capTimer = setTimeout(r, drainCapMs); });
      await Promise.race([once(stdout, 'drain'), cap]);
      clearTimeout(capTimer);
    }
  } catch { /* EPIPE / stream error — go straight to exit */ }
  _terminalState = 'exited';
  process.exit(code);
}

/**
 * Arm a hard deadline for a one-shot CLI. On fire it exits with `code`, naming
 * the deadline on stderr — a bounded wrong answer beats an unbounded wait,
 * because a hung CLI in a script or CI blocks until something else kills it.
 *
 * NOT unref'd: an unref'd timer cannot fire once it is the only thing left
 * holding the loop, which is precisely the state it exists to break.
 *
 * @param {number} ms
 * @param {{label?: string, code?: number}} [opts]
 * @returns {{disarm: () => void}}
 */
export function armExitWatchdog(ms, { label = 'cli', code = 124 } = {}) {
  const timer = setTimeout(() => {
    process.stderr.write(`  [${label}] hard deadline ${(ms / 1000).toFixed(0)}s exceeded — exiting ${code}\n`);
    void finishAndExit(code);
  }, ms);
  return { disarm: () => clearTimeout(timer) };
}

/**
 * The exit code to use when FORWARDING a child process's status as this
 * process's own: 0 stays 0, and every failure keeps a NON-ZERO LOW BYTE.
 *
 * WHY. A Windows exit code is 32 bits, but the shells and git read only its low
 * byte. Measured 2026-10-12 (Git 2.56.0.windows.2, MSYS bash 5.3.15):
 * `node -e "process.exit(256)"; echo $?` prints 0, and Git for Windows reads a
 * hook's status as `code & 0xff` (`WEXITSTATUS` in compat/mingw-posix.h). So a
 * child that failed with 256 — e.g. an MSYS process killed by SIGHUP, which
 * exits `1 << 8` — forwarded verbatim reads as SUCCESS one hop up. That is how a
 * gate prints "checks passed" for a run that failed
 * (docs/runbooks/prepush-sandbox.md §8).
 *
 * A failure keeps its low byte when that byte is non-zero (1, 3 and 130 still
 * mean what they meant); one whose low byte is zero becomes 1. A missing or
 * non-integer status (`spawnSync` reports `null` for a signal death) is a
 * failure, never a pass.
 *
 * @param {number|null|undefined} status
 * @returns {number} 0..255
 */
export function toShellExitCode(status) {
  if (status === 0) return 0;
  if (!Number.isInteger(status)) return 1;
  return (status & 0xff) || 1;
}

/** Tests only — the module-level terminal state is process-global. */
export function _resetTerminalState() { _terminalState = 'running'; }
