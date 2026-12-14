/**
 * @fileoverview The registry dispatcher — the ONE enforcement point for the
 * five cross-cutting contracts every legacy handler re-implemented by
 * convention (docs/plans/cross-skill-command-registry.md D2/D4/D5).
 *
 * Responsibilities (and deliberate non-responsibilities):
 *   - Per-command flag validation, both directions: an undeclared flag on the
 *     argv exits 2 (`assertKnownFlags` over declared ∪ payload-derived ∪
 *     universal), and a handler cannot READ an undeclared flag
 *     (`ctx.flag('x')` throws UNDECLARED_FLAG) — the two halves of the
 *     accepted-but-inert class (F4/F11/F16, --report-path).
 *   - Positional validation for `positionals:'none'` commands. For
 *     `{verbs}`, unknown verbs flow to the handler whose legacy usage
 *     message is the frozen surface.
 *   - Cloud init: `initLearningStore()` once, before the handler, for
 *     `cloud ≠ 'none'` commands (shadow R1-M2). `ctx.cloud` then carries the
 *     routing gate (`enabled` — the same pool-presence truth legacy used)
 *     plus the ADVISORY classification for envelope honesty.
 *   - Scope helpers bound to the declared policy — but resolution is LAZY
 *     (`ctx.resolveScope()`): legacy handlers resolve scope AFTER their own
 *     input validation and cloud check, and calling the resolver eagerly
 *     would run DB lookups on paths that never did (byte-compat is
 *     per-command ORDER, not just per-command envelope).
 *   - Emission mechanics + the outcome contract: the handler returns the
 *     FULL legacy envelope or throws CommandError; a returned envelope with
 *     `ok !== true` on a non-softFail command is CONTRACT_VIOLATION (audit
 *     R3-M2) — a migrated handler cannot hand-build "ok:true regardless"
 *     (F2/F3/F8/F15/F20) or return a failure-shaped success.
 *
 * dispatch() returns {envelope, exitCode} and NEVER calls process.exit —
 * main() owns the process boundary, tests call dispatch in-process.
 */
import { execSync } from '../child-process.mjs';
import { readFileSync } from 'node:fs';
import { assertKnownFlags, ArgvError } from '../cli-io.mjs';
import { getCommand, normalizeFlag, payloadFlags, UNIVERSAL_FLAGS } from './registry.mjs';
import { resolveCommandScope } from './scope.mjs';

/** Typed failure a handler throws instead of returning ok:false (plan D5). */
export class CommandError extends Error {
  constructor(code, message, extra = {}, exitCode = 2) {
    super(message);
    this.code = code;
    this.extra = extra;
    this.exitCode = exitCode;
  }
}

/**
 * Legacy `try { … } catch { emitError(err.code || 'EXCEPTION', …) }` shape.
 * A `CommandError` raised INSIDE `fn` is a command's own deliberate refusal
 * — re-thrown untouched, never re-wrapped (that would silently drop its
 * `extra`/`exitCode`). Consolidated here (arch:drift duplication cleanup) —
 * `commands/arch-query.mjs` and `commands/arch-refresh.mjs` each had their
 * own identical copy, both already importing `CommandError` from here.
 */
export async function passthroughErrors(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CommandError) throw err;
    throw new CommandError(err.code || 'EXCEPTION', err.message);
  }
}

// @duplicate-justification: target=scripts/lib/repo-context.mjs:commitSha reason=byte-compat verbatim move of cross-skill.mjs's git helpers; three copies exist only during migration and consolidate when the legacy pair retires in Phase 5 (consolidating now would change repo-context's baseDir contract mid-cluster)
function currentCommitSha() {
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch { return null; }
}

// @duplicate-justification: target=scripts/cross-skill.mjs:currentBranch reason=the legacy copy serves unmigrated handlers and retires with the legacy map in Phase 5; consolidating mid-migration would edit the byte-compat surface for no behaviour gain
function currentBranch() {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch { return null; }
}

/**
 * Parse `source`'s JSON as a payload object, or fail as BAD INPUT.
 *
 * A bare `JSON.parse` here threw a `SyntaxError`, which dispatch()'s catch-all
 * reported as `EXCEPTION` + stack at exit 1 — the "the tool broke" shape, for
 * what is a typo in an argument. Every other bad-input rejection on this CLI
 * (unknown flag, stray positional, unknown subcommand) is exit 2, so the two
 * were indistinguishable to anything checking `$?`.
 *
 * A non-object is rejected for the same reason one level up: `JSON.parse('7')`
 * succeeds, and then every `payload.x` read downstream is silently `undefined`.
 */
function parsePayloadJson(source, raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CommandError('BAD_PAYLOAD',
      `${source} is not valid JSON: ${err.message}`, {}, 2);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CommandError('BAD_PAYLOAD',
      `${source} must be a JSON object, got ${Array.isArray(parsed) ? 'an array' : parsed === null ? 'null' : typeof parsed}`, {}, 2);
  }
  return parsed;
}

function readPayloadFile(filePath) {
  if (!filePath || filePath.startsWith('--')) {
    throw new CommandError('BAD_PAYLOAD', '--payload-file needs a file path', {}, 2);
  }
  try {
    return readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    throw new CommandError('BAD_PAYLOAD', `--payload-file could not be read: ${err.message}`, {}, 2);
  }
}

/**
 * The legacy parsePayload algorithm (audit R3-H1 — precedence frozen):
 * `--json <inline>` wins, else `--stdin` reads fd 0, else a trailing
 * `{`-prefixed bare arg parses, else `{}`. `--payload-file <path>` sits between
 * the first two: the file is read as UTF-8 here, so no shell re-encodes it
 * (Windows PowerShell 5.1 pipes to a native command as ASCII by default).
 */
function parsePayload(rest) {
  const jsonIdx = rest.indexOf('--json');
  if (jsonIdx >= 0) {
    return parsePayloadJson('--json', rest[jsonIdx + 1] || '{}');
  }
  const fileIdx = rest.indexOf('--payload-file');
  if (fileIdx >= 0) {
    return parsePayloadJson('--payload-file', readPayloadFile(rest[fileIdx + 1]));
  }
  const stdinIdx = rest.indexOf('--stdin');
  if (stdinIdx >= 0) {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? parsePayloadJson('--stdin payload', raw) : {};
  }
  if (rest.length > 0 && rest[rest.length - 1].startsWith('{')) {
    return parsePayloadJson('the trailing bare-JSON argument', rest[rest.length - 1]);
  }
  return {};
}

/**
 * Bare words on the argv, excluding declared flags' values and (when the
 * payload admits one) the trailing bare-JSON arg.
 */
function findPositionals(rest, decls, payload) {
  const valued = new Set(
    decls.filter((d) => d.kind === 'valued' || d.kind === 'repeatable').map((d) => `--${d.name}`),
  );
  valued.add('--json'); // --json takes a value even though it is payload-derived
  valued.add('--payload-file');
  const out = [];
  let terminated = false; // POSIX `--`: everything after is positional
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    // Aligned with assertKnownFlags, which stops validating at `--` (audit
    // CA-r5): treating a post-`--` token as a flag here would mean the
    // validator and the consumer read the same argv differently — the
    // validated-vs-consumed drift this dispatcher exists to kill. NOTE:
    // parsePayload above deliberately does NOT honour `--` — it is the legacy
    // algorithm verbatim (R3-H1 frozen precedence), and legacy scanned the
    // full tail.
    if (!terminated && a === '--') { terminated = true; continue; }
    if (!terminated && a.startsWith('--')) {
      if (valued.has(a)) i += 1; // skip its value
      continue;
    }
    if ((payload === 'json' || payload === 'both') && i === rest.length - 1 && a.startsWith('{')) continue;
    out.push(a);
  }
  return out;
}

/** True when `--help` appears as a flag (not a valued flag's value, not after `--`). */
export function helpRequested(rest, decls) {
  const valued = new Set(
    decls.filter((d) => d.kind === 'valued' || d.kind === 'repeatable').map((d) => `--${d.name}`),
  );
  valued.add('--json');
  valued.add('--payload-file');
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--') return false;
    if (a === '--help') return true;
    // A valued flag consumes the NEXT token whatever it is — exactly as findPositionals does, so the
    // two scanners agree. `--note -- --help` therefore reads `--` as the value and `--help` as a flag:
    // the ambiguity resolves toward ANSWERING help, never toward running the handler.
    if (valued.has(a)) i += 1;
  }
  return false;
}

/** Usage text derived from the registry entry (never hand-listed). */
export function renderHelp(cmd, decls) {
  const flags = [
    ...decls.map((d) => `--${d.name}${d.kind === 'boolean' ? '' : ' <value>'}`),
    ...payloadFlags(cmd.payload),
  ];
  const verbs = cmd.positionals && cmd.positionals !== 'none' && cmd.positionals.verbs
    ? ` [${cmd.positionals.verbs.join('|')}]` : '';
  const head = `Usage: node scripts/cross-skill.mjs ${cmd.name}${verbs} [flags]\n`;
  return head + (flags.length ? `Flags:\n${flags.map((f) => `  ${f}`).join('\n')}\n` : '');
}

/**
 * Dispatch one registry command.
 *
 * @param {string[]} argv - process.argv (full)
 * @param {{deps?: object, cloudGate?: 'ready'|'off', now?: () => Date}} [overrides]
 *   test seams: `deps` replaces the store port; `cloudGate` forces the
 *   routing gate so hermetic tests can reach store paths (audit R3-H2).
 * @returns {Promise<{envelope: object|null, exitCode: number}>}
 */
export async function dispatch(argv, overrides = {}) {
  const [name, ...rest] = argv.slice(2);
  const cmd = getCommand(name);
  if (!cmd) throw new Error(`dispatch() called for a non-registry command "${name}" — route it to the legacy map`);

  // ── Flag validation (both directions start here) ──────────────────────────
  const decls = (cmd.flags ?? []).map(normalizeFlag);
  const allowed = [
    ...decls.map((d) => `--${d.name}`),
    ...payloadFlags(cmd.payload),
    ...UNIVERSAL_FLAGS,
  ];
  try {
    assertKnownFlags(argv, allowed, { cli: `cross-skill.mjs ${name}` });
  } catch (err) {
    if (err instanceof ArgvError) {
      process.stderr.write(`${err.message}\n`);
      return { envelope: null, exitCode: 2 };
    }
    throw err;
  }

  // ── --help: a pure read, BEFORE any work (AGENTS.md `--help` invariant) ──
  // `ledger mint --help` once ignored the flag and minted a work item
  // (2026-11-23). Answered here, for every registry command, ahead of positional
  // validation, handler load, store init and payload/stdin reads. A `--help`
  // that is the VALUE of a valued flag (`--note --help`) is data, not a request.
  if (helpRequested(rest, decls)) {
    process.stdout.write(renderHelp(cmd, decls));
    return { envelope: null, exitCode: 0 };
  }

  // ── Positional validation ────────────────────────────────────────────────
  const bare = findPositionals(rest, decls, cmd.payload);
  if (cmd.positionals === 'none' && bare.length > 0) {
    return {
      envelope: { ok: false, error: { code: 'BAD_INPUT',
        message: `${name} takes no positional arguments, got: ${bare.join(' ')}` } },
      exitCode: 2,
    };
  }

  // ── Load the handler — a registry name NEVER falls back to legacy ────────
  let handler;
  try {
    handler = await cmd.load();
    if (typeof handler !== 'function') throw new Error(`loader returned ${typeof handler}`);
  } catch (err) {
    return {
      envelope: { ok: false, error: { code: 'REGISTRY_LOAD_FAILED',
        message: `command "${name}" is registered but its handler failed to load: ${err.message}` } },
      exitCode: 1,
    };
  }

  // ── Deps + cloud ─────────────────────────────────────────────────────────
  const deps = overrides.deps
    ?? (await import('./store-port.mjs')).STORE_PORT;

  const cloud = { enabled: false, state: 'off' };
  if (cmd.cloud !== 'none') {
    if (overrides.cloudGate) {
      cloud.enabled = overrides.cloudGate === 'ready';
      cloud.state = overrides.cloudGate;
    } else {
      await deps.initLearningStore();
      cloud.enabled = await deps.isCloudEnabled();
      // Through the PORT, not a direct client-state import (audit CA-r6):
      // the port is the dispatcher's one store seam too, which keeps the
      // advisory classification stubbable with the same {deps} override that
      // stubs everything else.
      cloud.state = deps.getCloudState?.() ?? 'off';
    }
  }

  // ── ctx ──────────────────────────────────────────────────────────────────
  const declared = new Set(decls.map((d) => d.name));
  // Flag reads stop at the POSIX `--` terminator, exactly as assertKnownFlags
  // and findPositionals do (audit CD-r1). Cluster A aligned the positional
  // scanner and left the flag ACCESSORS scanning the whole tail — so the
  // dispatcher's own three readers disagreed about where flags end, which is
  // the validated-vs-consumed drift this dispatcher exists to kill, reproduced
  // inside it. (parsePayload deliberately does NOT honour `--`: it is the
  // legacy algorithm verbatim under the R3-H1 frozen-precedence mandate, and
  // legacy scanned the full tail — that divergence is declared, not accidental.)
  const flagRegion = (() => {
    const stop = rest.indexOf('--');
    return stop < 0 ? rest : rest.slice(0, stop);
  })();
  const flagValue = (n) => {
    const idx = flagRegion.indexOf(`--${n}`);
    return idx < 0 ? null : (flagRegion[idx + 1] ?? null);
  };
  let payloadCache;
  const ctx = {
    // The first bare positional (the sub-verb), NOT the raw argv tail: exposing
    // `rest` would let a handler parse flags around the declaration-checked
    // accessors, quietly reopening the accepted-but-inert class the accessors
    // close (audit CA-r1). A handler that needs more than the verb needs a
    // richer declaration, not a side door.
    verb: bare[0] ?? null,
    // The raw argv tail, exposed ONLY to `forward:` commands (conformance
    // enforces that pairing). A forwarder's whole contract is "hand this to
    // the target CLI verbatim", so it needs the tail the declaration-checked
    // accessors deliberately withhold from everyone else.
    forwardArgs: cmd.forward ? rest : undefined,
    cloud,
    deps,
    git: { commitSha: currentCommitSha, branch: currentBranch },
    flag(n) {
      if (!declared.has(n)) {
        throw new CommandError('UNDECLARED_FLAG',
          `handler for "${name}" read --${n}, which its registry entry does not declare — declare it or stop reading it`, {}, 1);
      }
      return flagValue(n);
    },
    hasFlag(n) {
      if (!declared.has(n)) {
        throw new CommandError('UNDECLARED_FLAG',
          `handler for "${name}" read --${n}, which its registry entry does not declare — declare it or stop reading it`, {}, 1);
      }
      return flagRegion.includes(`--${n}`);
    },
    /** Comma-split a single `--name a,b,c` into a trimmed list. */
    flagList(n) {
      const v = ctx.flag(n);
      return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
    },
    /** Collect EVERY occurrence of a repeatable `--name v`. */
    flagAll(n) {
      if (!declared.has(n)) {
        throw new CommandError('UNDECLARED_FLAG',
          `handler for "${name}" read --${n}, which its registry entry does not declare — declare it or stop reading it`, {}, 1);
      }
      const out = [];
      for (let i = 0; i < flagRegion.length; i += 1) {
        if (flagRegion[i] === `--${n}` && flagRegion[i + 1] != null) out.push(flagRegion[i + 1]);
      }
      return out;
    },
    payload() {
      if (cmd.payload === 'none') return {};
      if (payloadCache === undefined) payloadCache = parsePayload(rest);
      return payloadCache;
    },
    /**
     * The canonical cloud-off envelope for this command (registry
     * degradeShape; pinned to the captured legacy fixture by the goldens).
     * When the ADVISORY classification says the configured store is
     * unreachable, the additive `degraded` hint rides along (plan D4).
     */
    degrade() {
      const env = { ok: true, cloud: false, ...(cmd.degradeShape ?? {}) };
      if (cloud.state === 'unreachable') env.degraded = 'store-unreachable';
      return env;
    },
    /**
     * Resolve this command's declared scope policy. LAZY — call it where the
     * legacy handler resolved scope, so DB lookups keep their legacy order.
     * Applies the D3 dispatch table: error kinds become thrown CommandError
     * (fail closed) except where the policy admits pass-through.
     */
    async resolveScope(inputOverrides = {}) {
      const p = cmd.payload === 'none' ? {} : ctx.payload();
      const input = {
        explicitRepoId: (declared.has('repo-id') ? flagValue('repo-id') : null) ?? p.repoId ?? null,
        explicitRepoUuid: p.repoUuid ?? null,
        explicitRepoName: (declared.has('repo') ? flagValue('repo') : null) ?? null,
        allRepos: declared.has('all-repos') ? rest.includes('--all-repos') : false,
        ...inputOverrides,
      };
      const scope = await resolveCommandScope(cmd.scope, input, deps);
      if (scope.kind === 'error') {
        throw new CommandError(scope.code, scope.message, {}, scope.exitCode ?? 2);
      }
      return Object.freeze(scope);
    },
  };

  // ── Run + outcome contract ───────────────────────────────────────────────
  try {
    const envelope = await handler(ctx);
    if (envelope === undefined) {
      // A handler that emitted nothing (e.g. wrote a card to stdout) —
      // mirror the legacy `return undefined` → exit 0 contract.
      return { envelope: null, exitCode: 0 };
    }
    if (!envelope || typeof envelope !== 'object') {
      return {
        envelope: { ok: false, error: { code: 'CONTRACT_VIOLATION',
          message: `handler for "${name}" returned ${typeof envelope} instead of an envelope` } },
        exitCode: 1,
      };
    }
    // `reportsFailure` REPLACED `softFail` (2026-08-12). The old name conflated
    // two questions that need opposite answers:
    //
    //   1. "this ok:false is not really a failure" — a declined arm-eval run, a
    //      cloud-off read, an unmeasured history lookup. The honest fix is to
    //      stop saying ok:false, and every one of those was converted.
    //   2. "this IS a failure, and the PAYLOAD is the point" — lock-with-test's
    //      refusals name what to do next; record-persona-session carries the
    //      `correlationSummary` that explains why. Throwing signals the failure
    //      and discards the explanation.
    //
    // `softFail` answered both with "exit 0", which made (2) indistinguishable
    // from success to every caller that checks `$?`. `reportsFailure` keeps the
    // envelope AND exits 1 — so the payload survives and the shell is told the
    // truth. There is no remaining declaration that yields ok:false at exit 0,
    // which is what makes §2b F4's invariant absolute rather than baselined.
    const reportsFailure = cmd.reportsFailure === true
      || cmd.reportsFailure?.all === true
      || (Array.isArray(cmd.reportsFailure?.verbs) && cmd.reportsFailure.verbs.includes(bare[0]));
    // An envelope with NO `ok` field at all is a distinct, legitimate shape —
    // `final-review-pending` carries its outcome in `state`
    // (ready|disabled|unavailable) and deliberately exits 0 for all three,
    // because /ship-checked must continue through every one. There is no `ok` to lie
    // with there, so the validator does not apply; but the ABSENCE must be
    // DECLARED (`okless`), or a handler that simply forgot to return `ok`
    // would slip through under the same exemption.
    // FORWARDERS emit the sub-CLI's result VERBATIM and take their exit code
    // from it. That is not an exemption — it is the §2b F4 invariant already
    // holding: `friction-log` and `learning-replay` exit 1 on `ok:false`
    // today, which is exactly what F4 will make universal. Expressing it as a
    // declaration means the dispatcher still owns the exit code, and a
    // forwarder cannot silently start returning a failure at exit 0.
    if (cmd.forward) {
      return { envelope, exitCode: envelope.ok === false ? 1 : 0 };
    }
    if (!('ok' in envelope)) {
      if (cmd.okless?.reason) return { envelope, exitCode: 0 };
      return {
        envelope: { ok: false, error: { code: 'CONTRACT_VIOLATION',
          message: `handler for "${name}" returned an envelope with no \`ok\` field — declare \`okless\` with a reason if that is deliberate` } },
        exitCode: 1,
      };
    }
    if (envelope.ok !== true) {
      if (!reportsFailure) {
        return {
          envelope: { ok: false, error: { code: 'CONTRACT_VIOLATION',
            message: `handler for "${name}" RETURNED a non-ok envelope — failure must travel as CommandError, `
              + 'never as a returned ok:false (that is how five unverified-success bugs were built)' } },
          exitCode: 1,
        };
      }
      // Declared in-band failure: the envelope travels intact, and the exit
      // code still says "this failed". A declaration cannot buy exit 0.
      return { envelope, exitCode: 1 };
    }
    return { envelope, exitCode: 0 };
  } catch (err) {
    if (err instanceof CommandError) {
      return {
        envelope: { ok: false, error: { code: err.code, message: err.message, ...err.extra } },
        exitCode: err.exitCode,
      };
    }
    return {
      envelope: { ok: false, error: { code: 'EXCEPTION', message: err.message, stack: err.stack } },
      exitCode: 1,
    };
  }
}
