/**
 * @fileoverview Pure-ish helpers + executor for the cross-repo shared-cloud-config
 * feature. Per-user `~/.audit-loop.env` holds DSN + LLM keys; consumer repos
 * auto-inherit via the config.mjs loader (override:false fallback).
 *
 * Lib/CLI separation: this module owns assess + execute + helpers (with
 * injectable prompt/stdio). `scripts/setup-cloud.mjs` is the argv → executor
 * adapter. `scripts/sync-to-repos.mjs` imports the assess + executor from
 * here, never from setup-cloud.mjs.
 *
 * Plan: docs/plans/shared-cloud-config.md.
 *
 * @module scripts/lib/shared-cloud-config
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from './child-process.mjs';
import dotenv from 'dotenv';
import { atomicWriteFileSync } from './file-io.mjs';

// ── Constants ──────────────────────────────────────────────────────────────

// Vars that are SHARED across consumer repos (single rotation surface).
// Adding a new shared var: append here. The loader doesn't change.
export const SHARED_VARS = Object.freeze([
  'AUDIT_DB_URL', 'AUDIT_DB_SSL_MODE',
  'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY',
]);

// REQUIRED_VARS is a strict subset — source .env without these can't usefully
// populate the shared file. The assessor reports `misconfigured` when any
// REQUIRED_VAR is missing from source.
export const REQUIRED_VARS = Object.freeze(['AUDIT_DB_URL']);

// Single source of truth for the "DB connection group" — every env var that
// `db/client.mjs` (resolveDbUrl + buildPoolConfig) consumes to build a pool.
// `load-shared-env.mjs` reads this so the shared layer treats DB config as one
// provenance-keyed bundle (a higher layer's DSN → shared contributes none of
// these). Defined here (a leaf module imported by both load-shared-env and the
// db client) to avoid duplicating the key set and to dodge a load-shared-env ↔
// client.mjs import cycle. DSN_GROUP_KEYS is the subset that resolveDbUrl reads
// as the URL (canonical + deprecated alias).
export const DSN_GROUP_KEYS = Object.freeze(['AUDIT_DB_URL', 'AUDIT_POSTGRES_URL']);
export const DB_GROUP_KEYS = Object.freeze([
  ...DSN_GROUP_KEYS,
  'AUDIT_DB_SSL_MODE', 'AUDIT_POSTGRES_SSL_MODE',
  'AUDIT_DB_POOL_MAX',
]);

// Outcome model — single source of truth for both assess + execute + CLI exit.
export const OUTCOMES = Object.freeze({
  CREATED:         'created',          // file didn't exist; we wrote it
  UPDATED:         'updated',          // file existed; we applied add/change/remove
  ALREADY_CURRENT: 'already_current',  // file matches source; nothing to do
  USER_SKIPPED:    'user_skipped',     // operator declined the prompt
  MISCONFIGURED:   'misconfigured',    // source repo unresolvable / no .env / no required vars
  FATAL:           'fatal',            // unexpected error (parse failure, fs error)
});
export const EXIT_CODE_FOR = Object.freeze({
  created:         0,
  updated:         0,
  already_current: 0,
  user_skipped:    0,
  misconfigured:   4,
  fatal:           1,
});

// ── Paths ──────────────────────────────────────────────────────────────────

export function sharedEnvPath(homedir = os.homedir()) {
  return path.join(homedir, '.audit-loop.env');
}

/**
 * Absolute-path identity key, for comparing two paths that name the same
 * directory. NOT `file-io.mjs`'s `normalizePath` — that answers a different
 * question (a cwd-relative, always-lowercased dedup key for finding paths), and
 * lowercasing on a case-SENSITIVE filesystem would conflate two real directories
 * here. Realpath'd where possible so a symlinked checkout (`/tmp` →
 * `/private/tmp` on macOS, a junction on Windows) still matches git's own
 * resolved answer; a path that cannot be realpath'd (does not exist yet) falls
 * back to lexical resolution.
 */
function pathKey(p) {
  let r = path.resolve(p);
  try { r = fs.realpathSync.native(r); } catch { /* may not exist — lexical is fine */ }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

/** `dir` and every ancestor up to the filesystem root, nearest first. */
function ancestorChain(dir) {
  const out = [];
  let d = path.resolve(dir);
  for (;;) {
    out.push(d);
    const parent = path.dirname(d);
    if (parent === d) return out;
    d = parent;
  }
}

/**
 * `{repoRoot, mainRoot}` for the repository containing `cwd`, or null when
 * `cwd` is not inside a work tree (no repo, no git binary, bare repo).
 *
 * ONE `git rev-parse` for both answers — this now runs on every process's env
 * load, so the second spawn the previous implementation made is not free.
 * `--git-common-dir` is RELATIVE to the invocation cwd whenever the caller is in
 * the main checkout (`.git` at the root, `../../.git` two levels down), so it is
 * resolved against `cwd` and NOT against `process.cwd()` — the previous
 * `path.resolve(gitCommonDir, '..')` silently computed a main-worktree root for
 * whatever directory the *process* happened to be in, which is a different
 * repository whenever a caller passes an explicit `cwd` (check-setup does).
 */
function gitContext(cwd) {
  let out;
  try {
    out = execSync('git rev-parse --show-toplevel --git-common-dir', {
      cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch { return null; }
  // Indexed, not `.filter(Boolean)`: git emits the flags in the order given, and
  // dropping an empty first line would silently promote the common-dir into the
  // toplevel slot.
  const lines = out.split(/\r?\n/).map((l) => l.trim());
  if (!lines[0]) return null;
  return {
    repoRoot: path.resolve(lines[0]),
    mainRoot: lines[1] ? path.resolve(cwd, lines[1], '..') : null,
  };
}

/**
 * `cwd` and its ancestors, truncated at the repository root (inclusive).
 *
 * Fails CLOSED: if `repoRoot` never appears in the chain — a layout `pathKey`
 * could not reconcile — the search collapses to the repo root itself rather than
 * continuing up the unbounded chain. Escaping the repository is the defect this
 * function exists to prevent, so "I could not find the boundary" must never
 * degrade into "there is no boundary".
 */
function chainWithinRepo(cwd, repoRoot) {
  const rootKey = pathKey(repoRoot);
  const chain = [];
  for (const dir of ancestorChain(cwd)) {
    chain.push(dir);
    if (pathKey(dir) === rootKey) return chain;
  }
  return [repoRoot];
}

// Warn-once per resolved path: `check-setup` alone calls the resolver three
// times in one process, and a notice repeated per call reads as three problems.
const _announcedEnvPaths = new Set();
function defaultEnvNotice({ path: resolved, reason }) {
  if (_announcedEnvPaths.has(resolved)) return;
  _announcedEnvPaths.add(resolved);
  const why = {
    'repo-subdirectory': 'from a subdirectory — this is not the repo root .env',
    'main-worktree':     'from the MAIN worktree — this linked worktree has none',
    'outside-repo':      'from OUTSIDE any git repository — cwd is not in a work tree',
  }[reason] ?? reason;
  process.stderr.write(`  [env] .env resolved ${why}: ${resolved}\n`);
}

/**
 * Resolve the local `.env` for `cwd`. Returns an absolute path, or null.
 *
 * **Precedence — the repository owns the answer.**
 *   1. Inside a work tree: the nearest `.env` at or above `cwd`, searching only
 *      as far as the repository root. A consumer repo run from a subdirectory
 *      still finds its own root `.env`; a package-level `.env` still wins over
 *      the root one, because that is a decision made *inside* the repo.
 *   2. Still inside a work tree, nothing found: the MAIN worktree's root `.env`
 *      (`--git-common-dir/..`). `.env` is gitignored, so it is absent from every
 *      linked worktree — this is the branch that serves them.
 *   3. `cwd` is not in a work tree at all: an unbounded upward walk, the legacy
 *      behaviour, since there is no boundary to respect.
 *
 * A resolution outside a work tree can never be reached from inside one. That
 * asymmetry is the whole fix.
 *
 * **The incident (2026-08-17).** The order used to be the reverse — walk up
 * first, unbounded, and consult git only if the walk found nothing. A linked
 * worktree at `C:/tmp/ces-bakeoff` sat below a stray, months-old `C:/tmp/.env`;
 * the walk found the stray one directory up and returned it, so the git branches
 * — added to fix the 2026-08-15 worktree incident (see
 * {@link module:scripts/lib/load-env}) — were never reached. Five provider
 * credentials were unset while the real repo `.env` carried every one of them,
 * and nothing said so: a missing provider key makes a bake-off arm record as
 * `skipped-no-key` rather than error, so the run paid for five arms before the
 * completeness check rejected the snapshot. An `.env` above the repo root is
 * almost never the intended one, and preferring it silently was the bug.
 *
 * @param {string} [cwd]
 * @param {{onNotice?: (info: {path: string, reason: string}) => void}} [opts]
 *   `onNotice` fires whenever the resolved file is NOT the current repo's own
 *   root `.env` — a resolution that crosses that line is never silent. Injected
 *   for tests; the default writes one line to stderr.
 * @returns {string|null}
 */
export function discoverLocalEnvPath(cwd = process.cwd(), opts = {}) {
  return discoverLocalEnvLayers(cwd, opts)[0]?.path ?? null;
}

/** The stack's paths only, highest precedence first (for `resolveCloudConfig({localEnvPaths})`). */
export function localEnvPathsFor(cwd = process.cwd(), opts = {}) {
  return discoverLocalEnvLayers(cwd, opts).map((l) => l.path);
}

/**
 * The local `.env` STACK for `cwd`, highest precedence first — the one decision
 * {@link discoverLocalEnvPath} is a view of (its answer is entry 0).
 *
 * Entry 0 is chosen exactly as documented above. In a LINKED worktree whose own
 * search found a `.env`, the MAIN checkout's root `.env` is appended as an
 * UNDERLAY: the worktree's keys win, the main file fills the gaps.
 *
 * **The incident (2026-11-28, a work consumer on the Azure profile).** A one-line
 * worktree `.env` (`FINAL_REVIEW_PROVIDER=gemini`) used to REPLACE the main
 * checkout's, because a found file ended the search. Every key in the main
 * `.env` vanished; `OPENAI_API_KEY` fell through to `~/.audit-loop.env`, whose key
 * was stale, and the audit died on a 401 that read as "bad key". Nothing above
 * a repository root becomes reachable here: the only file added is the one the
 * `main-worktree` branch already reaches, `--git-common-dir/..`/`.env`.
 *
 * @param {string} [cwd]
 * @param {{onNotice?: (info: {path: string, reason: string}) => void}} [opts]
 * @returns {Array<{path: string, role: 'worktree'|'main'|'repo'|'outside-repo'}>}
 */
export function discoverLocalEnvLayers(cwd = process.cwd(), { onNotice = defaultEnvNotice } = {}) {
  const ctx = gitContext(cwd);

  if (ctx) {
    const linked = !!ctx.mainRoot && pathKey(ctx.mainRoot) !== pathKey(ctx.repoRoot);
    const main = linked ? path.join(ctx.mainRoot, '.env') : null;
    for (const dir of chainWithinRepo(cwd, ctx.repoRoot)) {
      const p = path.join(dir, '.env');
      if (!fs.existsSync(p)) continue;
      if (pathKey(dir) !== pathKey(ctx.repoRoot)) onNotice({ path: p, reason: 'repo-subdirectory' });
      if (main && fs.existsSync(main)) return [{ path: p, role: 'worktree' }, { path: main, role: 'main' }];
      return [{ path: p, role: 'repo' }];
    }
    if (main && fs.existsSync(main)) {
      onNotice({ path: main, reason: 'main-worktree' });
      return [{ path: main, role: 'main' }];
    }
    // Deliberately NOT falling through to the unbounded walk: we know which
    // repository this is, and it has no .env.
    return [];
  }

  for (const dir of ancestorChain(cwd)) {
    const p = path.join(dir, '.env');
    if (fs.existsSync(p)) {
      onNotice({ path: p, reason: 'outside-repo' });
      return [{ path: p, role: 'outside-repo' }];
    }
  }
  return [];
}

// ── Env parsing + serialization ────────────────────────────────────────────

// Standardise on dotenv.parse for all .env reads — same semantics as the
// runtime loader (config.mjs).
export function parseEnvText(text) {
  return dotenv.parse(text);
}
export function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return parseEnvText(fs.readFileSync(filePath, 'utf-8'));
}

/**
 * Compose a parsed `.env` stack (highest precedence first) the way the runtime
 * loader does — dotenv `override:false`, so the first file to set a key wins —
 * with the DB group as ONE bundle across FILES: it comes whole from the highest
 * file that names a DSN (either spelling, set OR blank — blank is the air-gap
 * signal). So a worktree DSN is never paired with the main checkout's SSL mode,
 * and a blank `AUDIT_DB_URL=` in the worktree is not undone by the main file's
 * `AUDIT_POSTGRES_URL`. With no DSN in any file the group merges key by key. A
 * single-file stack is exactly dotenv's own merge (no change from before
 * layering). When the LAUNCH environment already names a DSN, the layers BELOW
 * the top file contribute no DB key at all: the top file pairs with a launch DSN
 * exactly as a lone .env always did, and the underlay layering added can never
 * attach its SSL mode to a DSN it did not supply.
 * @param {Array<Record<string,string>>} parsedStack
 * @param {{launchNamesDsn?: boolean}} [opts]
 * @returns {Record<string,string>}
 */
export function composeLocalEnvStack(parsedStack, { launchNamesDsn = false } = {}) {
  const namesDsn = (layer) => DSN_GROUP_KEYS.some((k) => layer?.[k] !== undefined);
  const decider = launchNamesDsn ? 0 : parsedStack.findIndex(namesDsn); // -1: no file names a DSN
  const dbGroup = new Set(DB_GROUP_KEYS);
  const out = {};
  parsedStack.forEach((parsed, i) => {
    for (const [k, v] of Object.entries(parsed || {})) {
      if (Object.prototype.hasOwnProperty.call(out, k)) continue; // own keys only: `constructor` is a valid .env key
      if (dbGroup.has(k) && decider >= 0 && i !== decider) continue;
      out[k] = v;
    }
  });
  return out;
}

// Round-trip-safe writer. Raw `KEY=value` doesn't round-trip values with
// whitespace, quotes, `#`, newlines.
//
// dotenv quirks (verified against the installed dotenv, see tests/shared-cloud-config.test.mjs):
//   - Double-quoted: expands ONLY `\n` and `\r` escapes. A backslash is otherwise
//     LITERAL: `\\` stays two characters and `\"` stays backslash+quote, so a value
//     is never escaped by doubling backslashes (that would double them on every
//     rewrite). A literal backslash-n in the VALUE therefore cannot be written
//     with the `\n` escape: it would read back as a line break.
//   - Single-quoted / backtick: literal, no escape processing; may span lines.
//   - Unquoted (bare) value: read to end of line; `#` starts a comment, edge
//     whitespace is trimmed, a leading quote starts a quoted form.
//   - A raw CR (alone or in CRLF) is normalised to LF before parsing, so a CR in
//     a value is only expressible as the `\r` escape.
//
// Strategy: pick the form this function has always preferred (bare if plain;
// `'..'` when the value has `"` but no `'`; `".."` with newlines escaped when it
// has `'` or neither; bare when it has both quotes), but ACCEPT a form only if
// dotenv itself reads it back as exactly the value. If the preferred form fails,
// try the remaining forms in a fixed order. If none reads back, throw WITHOUT
// echoing the value (it may be a secret). Values that round-tripped before are
// written byte-identically.
/**
 * Does `enc` read back as exactly `value`, alone AND with other settings after it?
 * A form can pass alone and still be unsafe: in `" a\\"` the last backslash hides the
 * closing quote, so dotenv pairs the opening one with a quote on a LATER line.
 */
export function readsBackAs(enc, value) {
  return ['"', "'", '`'].every((q) => {
    try {
      const p = parseEnvText(`X=${enc}\nZ=${q}#z${q}\n`);
      return p.X === value && p.Z === '#z' && Object.keys(p).length === 2;
    } catch { return false; }
  });
}

export function serializeEnvValue(value) {
  if (typeof value !== 'string') value = String(value ?? '');
  const hasDouble = value.includes('"');
  const hasSingle = value.includes("'");
  const dqEscaped = `"${value.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
  // A bare value opening with a quote is unsafe in a FILE: dotenv pairs that quote
  // with one on a later line (a neighbouring assignment), though it reads back alone.
  const opensWithQuote = /^["'`]/.test(value);
  const bareOk = !opensWithQuote;
  const preferred = /^[A-Za-z0-9._:/?=&@%+~-]*$/.test(value) ? value
    : (hasDouble && hasSingle) ? (bareOk ? value : `\`${value}\``)
    : hasDouble ? `'${value}'`
    : dqEscaped;
  const candidates = [preferred, dqEscaped, `"${value}"`, `'${value}'`, `\`${value}\``, ...(bareOk ? [value] : [])];
  for (const enc of candidates) {
    if (readsBackAs(enc, value)) return enc;
  }
  throw new Error(
    'serializeEnvValue: no dotenv encoding reads this value back unchanged (bare-form blocker ' +
    'and every quote style fails, e.g. all three quote kinds with a `#` or edge whitespace). ' +
    'The value is not shown. Pre-encode it (JSON / base64) before writing to the shared file.'
  );
}

// ── Source-repo identity ───────────────────────────────────────────────────

// Deterministic single-signal sentinel: `scripts/sync-to-repos.mjs` is
// source-exclusive (NOT in CORE_ENTRY / ARCH_ENTRY; never synced to
// consumer repos). Its presence is sufficient proof of source-repo identity.
function isSourceRepo(candidatePath) {
  return fs.existsSync(path.join(candidatePath, 'scripts/sync-to-repos.mjs'));
}

// Resolution order:
//   1. explicit `--source-repo <path>` flag (CLI) or `explicitFlag` arg
//   2. CLAUDE_AUDIT_LOOP_DIR env override
//   3. cwd IF it's the source repo (verified by sentinel)
//   4. parent's siblings — ONLY if exactly one matches the sentinel.
//      R1-audit H4/H7: multiple matches → return null with `reason:
//      'ambiguous-siblings'` and the candidate list. Operator must set
//      CLAUDE_AUDIT_LOOP_DIR or --source-repo to disambiguate. The prior
//      "first match wins" was filesystem-iteration-order-dependent →
//      different machines/file-system orderings could pick different repos.
// R2-audit M2/M8: unified discriminated return contract. Always returns
// {type: 'resolved'|'ambiguous'|'invalid-override'|'none', ...}. Callers
// branch on `.type` only.
export function resolveSourceRepo({ explicitFlag = null, cwd = process.cwd() } = {}) {
  // (1) explicit flag — operator's wishes win, fail-fast if invalid
  if (explicitFlag) {
    return isSourceRepo(explicitFlag)
      ? { type: 'resolved', path: explicitFlag, source: 'flag' }
      : { type: 'invalid-override', source: 'flag', value: explicitFlag };
  }
  // (2) env override — R2-audit H3: explicit override that points at a
  // non-source path must NOT silently fall through to cwd/sibling scan.
  // Operator who set CLAUDE_AUDIT_LOOP_DIR meant it; report the bad value.
  if (process.env.CLAUDE_AUDIT_LOOP_DIR) {
    return isSourceRepo(process.env.CLAUDE_AUDIT_LOOP_DIR)
      ? { type: 'resolved', path: process.env.CLAUDE_AUDIT_LOOP_DIR, source: 'env' }
      : { type: 'invalid-override', source: 'env', value: process.env.CLAUDE_AUDIT_LOOP_DIR };
  }
  // (3) cwd
  if (isSourceRepo(cwd)) {
    return { type: 'resolved', path: cwd, source: 'cwd' };
  }
  // (4) sibling scan — ambiguous if >1 match.
  // Scan the parents of BOTH the main checkout and cwd. Outside a worktree the
  // two are the same directory and this is byte-identical to the previous
  // single-parent scan. Inside one they differ, and only the main checkout's
  // parent can see sibling repos: a linked worktree lives at
  // `<repo>/.claude/worktrees/<name>`, so `dirname(cwd)` enumerates sibling
  // WORKTREES. Measured 2026-09-04 in a consumer — the managed pre-push hook's
  // mirror of this scan found nothing and skipped its audit with exit 0 on
  // every push made from a worktree.
  // Candidates are unioned before the 0/1/>1 rule so the ambiguity contract
  // still holds across anchors — two anchors must not turn an ambiguous
  // result into a first-anchor-wins one.
  // `gitContext` already resolves `--git-common-dir` against `cwd` and hands
  // back the MAIN checkout's root — the single oracle for this question in
  // this file. Do not re-derive it here.
  const mainRoot = gitContext(cwd)?.mainRoot ?? null;
  const parents = [];
  for (const base of [mainRoot, cwd]) {
    if (!base) continue;
    const parent = path.dirname(base);
    if (!parents.includes(parent)) parents.push(parent);
  }
  const matches = [];
  for (const parent of parents) {
    let entries;
    try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const candidate = path.join(parent, e.name);
      if (candidate === cwd) continue;
      if (matches.includes(candidate)) continue;
      if (isSourceRepo(candidate)) matches.push(candidate);
    }
  }
  if (matches.length === 0) return { type: 'none' };
  if (matches.length === 1) return { type: 'resolved', path: matches[0], source: 'sibling' };
  return { type: 'ambiguous', candidates: matches.sort() };
}

// ── Diff model ─────────────────────────────────────────────────────────────

// Full add/change/remove diff. Unmanaged keys (anything outside SHARED_VARS)
// are NEVER included — operator-added vars in the shared file survive updates.
export function diffSharedEnv({ sharedPath: sp, sourcePath, managedKeys = SHARED_VARS }) {
  const shared = parseEnvFile(sp);
  const source = parseEnvFile(sourcePath);
  const result = { add: {}, change: {}, remove: {}, unchanged: {} };
  for (const key of managedKeys) {
    const s = shared[key];
    const src = source[key];
    if (src !== undefined && s === undefined)      result.add[key] = src;
    else if (src !== undefined && s !== src)       result.change[key] = { from: s, to: src };
    else if (src === undefined && s !== undefined) result.remove[key] = s;
    else if (src !== undefined && s === src)       result.unchanged[key] = s;
  }
  return result;
}

// ── Write (secure-mode-at-open, atomic) ────────────────────────────────────

/**
 * Atomically rewrite the shared cloud-config file with the managed key set,
 * preserving operator-added unmanaged keys.
 *
 * Preservation contract (R2-audit M9): only the *parsed key/value pairs*
 * for non-SHARED_VARS keys survive a round-trip. Specifically dropped:
 *   - all comments (header + inline)
 *   - original line ordering (managed keys are re-emitted in SHARED_VARS
 *     order, then unmanaged keys in `Object.entries(existing)` order)
 *   - original quoting style (every value is re-serialised via
 *     `serializeEnvValue`, which may switch quote style or strip outer
 *     quotes that were redundant)
 *
 * Operators who need to keep their own comments / formatting in the shared
 * file should manage those keys outside the SHARED_VARS set AND accept that
 * any rewrite (sync trigger, setup:cloud run) erases their formatting. The
 * file is intentionally a managed artifact — not a hand-edited config.
 *
 * @param {string} filePath - absolute path to the shared env file
 * @param {Record<string,string>} managedVars - new values for SHARED_VARS keys
 * @param {{mode?: number}} [opts] - file mode (default 0o600)
 */
export function writeSharedEnv(filePath, managedVars, { mode = 0o600 } = {}) {
  const existing = parseEnvFile(filePath);
  const preserved = {};
  for (const [k, v] of Object.entries(existing)) {
    if (!SHARED_VARS.includes(k)) preserved[k] = v;
  }
  const lines = [
    '# managed by scripts/lib/shared-cloud-config.mjs — edit source repo .env + run `npm run sync` to update',
  ];
  for (const k of SHARED_VARS) {
    if (managedVars[k] !== undefined) lines.push(`${k}=${serializeEnvValue(managedVars[k])}`);
  }
  if (Object.keys(preserved).length > 0) {
    // Gemini-r3-r3 M4: header text rewritten to be HONEST about what
    // survives. The previous "preserved across updates" wording invited
    // operators to hand-add comments and formatting that dotenv.parse
    // silently strips on the next rewrite. The current behaviour preserves
    // KEY=VALUE pairs only; comments and ordering die. Say so plainly.
    lines.push('',
      '# unmanaged keys — KEY=VALUE pairs survive rewrites, but any',
      '# comments / blank lines / formatting in this section will be',
      '# stripped by the next `setup:cloud` or sync trigger.');
    for (const [k, v] of Object.entries(preserved)) lines.push(`${k}=${serializeEnvValue(v)}`);
  }
  const text = lines.join('\n') + '\n';
  // Validate at the persistence boundary: every encoding passed alone, but dotenv
  // reads the whole file, where a neighbour can change how a line parses. Refuse
  // (old file untouched), naming keys only, never values.
  const intended = { ...preserved };
  for (const k of SHARED_VARS) if (managedVars[k] !== undefined) intended[k] = String(managedVars[k] ?? '');
  const got = parseEnvText(text);
  const bad = Object.keys(intended).filter((k) => got[k] !== intended[k]);
  const extra = Object.keys(got).filter((k) => !Object.hasOwn(intended, k));
  if (bad.length || extra.length) {
    // Name only keys from the fixed managed list; other names may be fragments of a secret.
    const named = bad.filter((k) => SHARED_VARS.includes(k));
    const others = bad.length - named.length + extra.length;
    throw new Error(
      `writeSharedEnv: dotenv would not read the finished file as intended (managed key(s): ${named.join(', ') || 'none'}; ` +
      `${others} other key(s) affected). The existing file was left untouched; values and other names are not shown.`);
  }
  // Atomic write with secure mode at open (file-io.mjs extension).
  atomicWriteFileSync(filePath, text, { mode });
  // Windows: mode is largely ignored at file creation; best-effort chmod
  // after for parity (Windows ACLs aren't meaningfully changed by chmod
  // either, so this is symbolic).
  if (process.platform === 'win32') {
    try { fs.chmodSync(filePath, mode); } catch { /* expected */ }
  }
}

// ── Effective-config resolution (used by check-setup) ──────────────────────

// Models the full runtime precedence:
//   1. process.env IFF differs from both files (genuine external override)
//   2. local .env
//   3. shared ~/.audit-loop.env
// The differ-check is load-bearing: config.mjs's dotenv.config() ALREADY
// copies local + shared into process.env, so a naïve "process.env first"
// check would always report source: 'process-env' after the loader runs.
//
// The local layer is the `.env` STACK (`discoverLocalEnvLayers`), composed with
// the top file winning — the runtime's own composition, so check-setup in a
// worktree reports the DSN the runtime will actually see. `localEnvPath` (one
// file) is kept for callers that pin a single file.
export function resolveCloudConfig({
  processEnv     = process.env,
  localEnvPath,
  localEnvPaths  = localEnvPath !== undefined
    ? (localEnvPath ? [localEnvPath] : [])
    : discoverLocalEnvLayers().map((l) => l.path),
  sharedPath: sp = sharedEnvPath(),
} = {}) {
  const local  = composeLocalEnvStack(localEnvPaths.map((p) => parseEnvFile(p)));
  const shared = parseEnvFile(sp);
  const result = {};
  for (const key of SHARED_VARS) {
    const peVal     = processEnv[key];
    const localVal  = local[key];
    const sharedVal = shared[key];
    // Gemini-r3-r4 G2: peSet = present in env, INCLUDING explicit empty
    // string. `export AUDIT_DB_URL=""` is a deliberate operator override
    // (disable cloud). The previous `peVal !== ''` short-circuit silently
    // fell through to file values, misreporting the source. Downstream
    // consumers (check-setup, store) interpret value === '' however they
    // want; resolveCloudConfig's job is to report the truth.
    const peSet     = peVal !== undefined;
    if (peSet && peVal !== localVal && peVal !== sharedVal) {
      result[key] = { value: peVal, source: 'process-env' };
    } else if (localVal !== undefined) {
      result[key] = { value: localVal,  source: 'local'  };
    } else if (sharedVal !== undefined) {
      result[key] = { value: sharedVal, source: 'shared' };
    } else if (peSet) {
      // peVal == localVal == undefined branch above, OR all three undefined.
      // If we reach here, peSet is true but files are empty → external set.
      result[key] = { value: peVal, source: 'process-env' };
    } else {
      result[key] = { value: null, source: 'unset' };
    }
  }
  return result;
}

// ── Assess (pure) ──────────────────────────────────────────────────────────

// Returns the plan without acting. Sync trigger consumes this and skips
// silently on `already_current`; CLI executor renders human / writes file.
export function assessSharedCloudConfig({
  sourceRepoDir,
  sharedPath: spOverride = null,
  homedir = os.homedir(),
  explicitFlag = null,
} = {}) {
  const sp = spOverride ?? sharedEnvPath(homedir);
  // Source-repo resolution with discriminated-union output.
  const resolution = sourceRepoDir
    ? (isSourceRepo(sourceRepoDir)
        ? { type: 'resolved', path: sourceRepoDir, source: 'arg' }
        : { type: 'invalid-override', source: 'arg', value: sourceRepoDir })
    : resolveSourceRepo({ explicitFlag, cwd: process.cwd() });

  if (resolution.type === 'none') {
    return {
      outcome: OUTCOMES.MISCONFIGURED,
      reason: 'no-source-repo',
      sharedPath: sp,
      message:
        `Source repo not found. Resolution order tried: --source-repo flag, ` +
        `CLAUDE_AUDIT_LOOP_DIR env, cwd, sibling dirs.\nEither set ` +
        `CLAUDE_AUDIT_LOOP_DIR=<path>, run from the source repo, or write ${sp} manually with:\n` +
        `  AUDIT_DB_URL=postgresql://...\n  AUDIT_DB_SSL_MODE=no-verify\n`,
    };
  }
  // R2-audit H3: explicit override pointed at a non-source path. Surface
  // the bad value rather than silently falling back to auto-discovery.
  if (resolution.type === 'invalid-override') {
    return {
      outcome: OUTCOMES.MISCONFIGURED,
      reason: 'invalid-override',
      sharedPath: sp,
      override: { source: resolution.source, value: resolution.value },
      message:
        `Explicit override via ${resolution.source === 'env' ? 'CLAUDE_AUDIT_LOOP_DIR' : '--source-repo'} ` +
        `points at "${resolution.value}", but that directory is not a source repo ` +
        `(missing scripts/sync-to-repos.mjs sentinel). Fix the path or unset the override.\n`,
    };
  }
  // R1-audit H4/H7: ambiguous sibling scan → refuse to pick.
  if (resolution.type === 'ambiguous') {
    return {
      outcome: OUTCOMES.MISCONFIGURED,
      reason: 'ambiguous-source-repo',
      sharedPath: sp,
      candidates: resolution.candidates,
      message:
        `Multiple source-repo candidates found in sibling dirs:\n` +
        resolution.candidates.map(c => `  - ${c}`).join('\n') +
        `\nDisambiguate by setting CLAUDE_AUDIT_LOOP_DIR=<path> or passing --source-repo <path>.\n`,
    };
  }
  // type === 'resolved' falls through.
  const sourcePath = path.join(resolution.path, '.env');
  if (!fs.existsSync(sourcePath)) {
    return {
      outcome: OUTCOMES.MISCONFIGURED,
      reason: 'source-env-missing',
      sharedPath: sp, sourcePath, resolution,
      message: `Source repo at ${resolution.path} has no .env file. Set up the source repo first.\n`,
    };
  }
  const sourceParsed = parseEnvFile(sourcePath);
  const missingRequired = REQUIRED_VARS.filter(k => !sourceParsed[k]);
  if (missingRequired.length > 0) {
    return {
      outcome: OUTCOMES.MISCONFIGURED,
      reason: 'source-missing-required',
      sharedPath: sp, sourcePath, resolution, missingRequired,
      message:
        `Source repo .env (${sourcePath}) is missing required var(s): ` +
        `${missingRequired.join(', ')}. Set them in the source repo .env before running setup:cloud.\n`,
    };
  }

  const deltas = diffSharedEnv({ sharedPath: sp, sourcePath });
  const totalChanges = Object.keys(deltas.add).length
                      + Object.keys(deltas.change).length
                      + Object.keys(deltas.remove).length;
  if (totalChanges === 0) {
    return { outcome: OUTCOMES.ALREADY_CURRENT, sharedPath: sp, sourcePath, resolution, deltas };
  }
  return {
    outcome: fs.existsSync(sp) ? OUTCOMES.UPDATED : OUTCOMES.CREATED,
    proposed: true,
    sharedPath: sp, sourcePath, resolution, deltas,
  };
}

// ── Renderers ──────────────────────────────────────────────────────────────

function maskDsn(v) {
  return typeof v === 'string' ? v.replace(/:[^:@\s/]+@/, ':***@') : v;
}

export function formatDeltaPreview(deltas) {
  const lines = [];
  for (const [k, v] of Object.entries(deltas.add)) {
    lines.push(`  + ${k}=${k === 'AUDIT_DB_URL' ? maskDsn(v) : '***'}  (new)`);
  }
  for (const [k, { from, to }] of Object.entries(deltas.change)) {
    const f = k === 'AUDIT_DB_URL' ? maskDsn(from) : '***';
    const t = k === 'AUDIT_DB_URL' ? maskDsn(to)   : '***';
    lines.push(`  ~ ${k}: ${f} → ${t}`);
  }
  for (const k of Object.keys(deltas.remove)) {
    lines.push(`  - ${k}  (revoked in source)`);
  }
  return lines.join('\n');
}

// ── Executor (CLI + sync trigger both call this) ───────────────────────────

export async function runSetupCloud({
  prompt,
  dryRun        = false,
  autoYes       = false,
  sourceRepoDir = null,
  explicitFlag  = null,
  stdio         = process.stderr,
  homedir       = undefined,
  format        = 'human',
} = {}) {
  if (!autoYes && !prompt) {
    throw new Error('runSetupCloud: prompt is required unless autoYes:true');
  }
  const assessment = assessSharedCloudConfig({ sourceRepoDir, homedir, explicitFlag });

  if (assessment.outcome === OUTCOMES.MISCONFIGURED ||
      assessment.outcome === OUTCOMES.ALREADY_CURRENT) {
    return emitResult(assessment, { format, stdio });
  }

  if (!autoYes) {
    const verb = assessment.outcome === OUTCOMES.CREATED ? 'Create' : 'Update';
    const ok = await prompt(
      `${verb} ${assessment.sharedPath}?\n${formatDeltaPreview(assessment.deltas)}\n(Y/n) `
    );
    if (!ok) {
      return emitResult({ ...assessment, outcome: OUTCOMES.USER_SKIPPED }, { format, stdio });
    }
  }
  if (dryRun) {
    return emitResult({ ...assessment, dryRun: true }, { format, stdio });
  }

  const desired = {};
  for (const k of Object.keys(assessment.deltas.unchanged)) desired[k] = assessment.deltas.unchanged[k];
  for (const k of Object.keys(assessment.deltas.add))       desired[k] = assessment.deltas.add[k];
  for (const k of Object.keys(assessment.deltas.change))    desired[k] = assessment.deltas.change[k].to;
  writeSharedEnv(assessment.sharedPath, desired);

  return emitResult(assessment, { format, stdio });
}

// Dogfooding finding (post-/ship 2026-05-23): the JSON renderer was
// emitting cleartext secret values from the `add` / `change` buckets,
// defeating the chmod 0600 design. Mask the same way `formatDeltaPreview`
// does — AUDIT_DB_URL keeps its host/port (masked password) for
// diagnostic value; all other SHARED_VARS render as `***`.
function maskDeltasForOutput(deltas) {
  if (!deltas) return deltas;
  const m = { add: {}, change: {}, remove: { ...deltas.remove }, unchanged: { ...deltas.unchanged } };
  for (const [k, v] of Object.entries(deltas.add)) {
    m.add[k] = k === 'AUDIT_DB_URL' ? maskDsn(v) : '***';
  }
  for (const [k, { from, to }] of Object.entries(deltas.change)) {
    m.change[k] = {
      from: k === 'AUDIT_DB_URL' ? maskDsn(from) : '***',
      to:   k === 'AUDIT_DB_URL' ? maskDsn(to)   : '***',
    };
  }
  // `unchanged` is operator-controlled data we read back from the file;
  // mask the same way for consistency (a value being "unchanged" is itself
  // information, but the raw secret in stdout is the leak we're closing).
  for (const k of Object.keys(deltas.unchanged)) {
    m.unchanged[k] = k === 'AUDIT_DB_URL' ? maskDsn(deltas.unchanged[k]) : '***';
  }
  return m;
}

function emitResult(assessment, { format, stdio }) {
  const result = { ...assessment, exitCode: EXIT_CODE_FOR[assessment.outcome] };
  if (format === 'json') {
    // JSON output is contractual; goes to stdout regardless of stdio injection.
    // Mask secret values — the JSON output is for machine introspection
    // ("did the assessment succeed? what bucket is each key in?"), NOT for
    // exfiltrating the raw secrets which the operator already has in .env.
    const safe = { ...result, deltas: maskDeltasForOutput(result.deltas) };
    process.stdout.write(JSON.stringify(safe, null, 2) + '\n');
  } else {
    renderHumanResult(result, stdio);
  }
  return result;
}

function renderHumanResult(r, stdio) {
  if (r.outcome === OUTCOMES.MISCONFIGURED) { stdio.write(r.message); return; }
  if (r.outcome === OUTCOMES.ALREADY_CURRENT) {
    stdio.write(`shared cloud config: ${r.sharedPath} — in sync with source repo .env\n`);
    return;
  }
  if (r.outcome === OUTCOMES.USER_SKIPPED) { stdio.write('Skipped.\n'); return; }
  if (r.dryRun) {
    stdio.write(
      `(dry-run) would ${r.outcome === OUTCOMES.CREATED ? 'create' : 'update'} ${r.sharedPath}:\n` +
      `${formatDeltaPreview(r.deltas)}\n`
    );
    return;
  }
  stdio.write(`${r.outcome === OUTCOMES.CREATED ? 'Created' : 'Updated'} ${r.sharedPath} (mode 0600).\n`);
  if (process.platform === 'win32') {
    stdio.write(
      '[setup:cloud] note: chmod is a no-op on Windows; file permissions inherit from %USERPROFILE%\n'
    );
  }
  if (r.outcome === OUTCOMES.CREATED) {
    stdio.write(
      'Consumer repos will now inherit these on next run. ' +
      'Run `npm run arch:refresh` to populate the symbol index.\n'
    );
  }
}

// Test-only — match the project's _internals export pattern.
export const _internals = Object.freeze({
  isSourceRepo,
  maskDsn,
  maskDeltasForOutput,
  emitResult,
  renderHumanResult,
});
