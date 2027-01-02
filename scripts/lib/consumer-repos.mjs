/**
 * @fileoverview Single source of truth for the consumer-repo list.
 * Imported by `scripts/sync-to-repos.mjs`, `scripts/install-prepush-hook.mjs`,
 * and any future per-repo tooling.  Adding a new consumer repo here
 * auto-extends every script that consumes this list.
 *
 * Each entry has:
 *   - `name`:  human/display name + GitHub repo basename
 *   - `alias`: short flag for `--target <alias>`
 *   - `path`:  absolute filesystem path on the dev machine; resolved via
 *              `import.meta.dirname` so the constant works regardless of
 *              cwd at invocation time
 *   - `merge`: OPTIONAL — `'manual'` or `'auto'` (absent = `'auto'`). Who
 *              merges this consumer's `sync:pr` PRs. `'manual'` means the
 *              consumer's own coordinator merges, so `sync:pr` must not arm
 *              auto-merge unless an explicit `--merge` says so. Lives HERE,
 *              not in an operator's memory of `--no-merge`: wine#1380
 *              auto-merged against wine's rule because the flag was forgotten.
 *
 * @module scripts/lib/consumer-repos
 */
import fs from 'node:fs';
import path from 'node:path';

// `import.meta.dirname` resolves to scripts/lib/, so '../..' is the root of the
// checkout THIS MODULE IS RUNNING FROM. In the main checkout that is the repo
// root; in a linked git worktree it is the worktree. The two are not
// interchangeable — see `mainCheckoutRoot` below.
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/**
 * The MAIN checkout of this repository — what the `../sibling` consumer paths
 * below have always meant.
 *
 * **The bug this fixes (field-found 2026-07-30).** A `git push` from a linked
 * worktree at `<main>/.claude/worktrees/<wt>` ran the pre-push sync, which
 * resolved every registered consumer against the WORKTREE. Both looked for
 * `<main>/.claude/worktrees/wine-cellar-app`, neither existed, both were
 * skipped — and the run still printed a green "Sync complete", so the push
 * reported success having propagated nothing. The `path` doc above says the
 * constant "works regardless of cwd at invocation time", which is true and was
 * never the exposure: `import.meta.dirname` is immune to cwd but not to which
 * checkout the module was loaded from.
 *
 * Read from the filesystem rather than by shelling out to
 * `git worktree list`: a linked worktree's `.git` is a FILE containing
 * `gitdir: <main>/.git/worktrees/<name>`, which is the whole answer, and a
 * subprocess in a module this widely imported would cost every consumer of the
 * list a git invocation to learn something already written on disk.
 *
 * Every unrecognised shape returns `start` — today's behaviour — rather than
 * guessing. A submodule's `.git` file points at `<super>/.git/modules/<name>`,
 * whose grandparent is emphatically not a checkout root, and a submodule's
 * siblings are its own anyway.
 *
 * @param {string} start root of the checkout this module was loaded from
 * @returns {string} the main checkout root, or `start` when that cannot be established
 */
function mainCheckoutRoot(start) {
  const dotGit = path.join(start, '.git');
  let st;
  try {
    st = fs.statSync(dotGit);
  } catch {
    return start;                                   // not a git checkout at all
  }
  if (st.isDirectory()) return start;               // already the main checkout

  let gitdir;
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (!m) return start;
    gitdir = path.resolve(start, m[1].trim());      // may be relative to `start`
  } catch {
    return start;
  }

  // <main>/.git/worktrees/<name> → <main>. Both path components are asserted
  // rather than assumed: anything else is a layout we do not model.
  const worktreesDir = path.dirname(gitdir);
  if (path.basename(worktreesDir) !== 'worktrees') return start;
  const commonGitDir = path.dirname(worktreesDir);
  if (path.basename(commonGitDir) !== '.git') return start;
  return path.dirname(commonGitDir);
}

/**
 * Anchor for every RELATIVE consumer path — the main checkout, so a sync run
 * from a worktree targets the same consumers a run from the main checkout does.
 *
 * Deliberately NOT the same value as `sourceRepoRoot()`. This one answers
 * "where do my sibling repos live"; that one answers "what must I refuse to
 * write into". They coincide in the main checkout and diverge in a worktree,
 * which is exactly why `assertNotSourceRepo` now checks BOTH.
 */
const SIBLING_ANCHOR = mainCheckoutRoot(REPO_ROOT);

/**
 * This bundle's own repo root, canonicalised.
 *
 * Exported because `resolveAdHocTarget` must refuse it, and the containment test
 * has to compare REAL paths — a checkout reached through a symlink (`/var` →
 * `/private/var`, a junctioned drive) would otherwise look like a different
 * directory and slip past.
 *
 * **Resolution failure is NOT silently degraded to `path.resolve`.** An earlier
 * version caught the error and fell back to lexical normalisation, which quietly
 * weakened the S2 comparison to a string test at exactly the moment
 * canonicalisation could not be established — the opposite of failing closed. It
 * is resolved lazily and cached so a module-load-time filesystem hiccup cannot
 * make importing this module throw; the throw lands on the caller that actually
 * needs the guarantee.
 *
 * @returns {string} canonical absolute path to this repo's root
 * @throws {Error} if the source root cannot be canonicalised
 */
let _sourceRepoRootCache = null;
export function sourceRepoRoot() {
  if (_sourceRepoRootCache) return _sourceRepoRootCache;
  try {
    _sourceRepoRootCache = fs.realpathSync(REPO_ROOT);
  } catch (err) {
    throw new Error(
      `cannot canonicalise the source repo root ${REPO_ROOT} (${err.code}) — `
      + 'refusing to compare containment against a non-canonical path',
    );
  }
  return _sourceRepoRootCache;
}

/**
 * Eagerly-resolved convenience binding for callers (tests, diagnostics) that
 * just want the value. Falls back to the lexical form ONLY for display; every
 * security decision goes through `sourceRepoRoot()`, which throws instead.
 */
export const SOURCE_REPO_ROOT = (() => {
  try { return sourceRepoRoot(); } catch { return path.resolve(REPO_ROOT); }
})();

// Public, committed consumer entries. Anchored to the MAIN checkout, never to
// the worktree this module happens to be loaded from.
const BASE_REPOS = [
  // wine's rule: its sync PRs are merged by the WCA coordinator, never auto-merged (wine#1380).
  { name: 'wine-cellar-app', alias: 'wine', path: path.resolve(SIBLING_ANCHOR, '..', 'wine-cellar-app'), merge: 'manual', stripAiCoAuthors: true },
  { name: 'ai-organiser',    alias: 'ai',   path: path.resolve(SIBLING_ANCHOR, '..', 'ai-organiser'), stripAiCoAuthors: true },
];

const LOCAL_REGISTRY_BASENAME = 'consumer-repos.local.json';

/** Legal values of a registry entry's optional `merge` field. Absent means `'auto'`. */
export const MERGE_POLICIES = Object.freeze(['auto', 'manual']);

/** Legal `telemetry.cadence` of an expected exporter (docs/plans/private-store-telemetry-path.md §2.3). */
export const TELEMETRY_CADENCES = Object.freeze(['weekly', 'on-demand']);

/**
 * Where the local registry may live, most-specific first.
 *
 * **The bug this fixes (field-found 2026-08-28), and why it is the SAME bug as
 * `SIBLING_ANCHOR` one layer over.** The 2026-07-30 fix above taught the
 * registry's consumer *paths* to hang off the main checkout — but the lookup of
 * the file that LISTS them still used `import.meta.dirname`, i.e. the worktree.
 * `consumer-repos.local.json` is gitignored, so `git worktree add` never
 * populates it: a `/ship-checked` from a linked worktree resolved only the two
 * committed `BASE_REPOS`, silently dropped every privately-registered consumer,
 * and printed `Targets: 2/2 reached · Errors: 0` — true of the list it built,
 * and silent about the list it should have built. Measured shipping `bc6487f6`:
 * one consumer went stale with nothing in the push output to hint at it.
 *
 * Half a fix would have been worse than none here: anchoring the paths while
 * leaving the file lookup behind is what produced a bug that only appears in
 * worktrees, only for private consumers, and only as an absence.
 *
 * Falling back to the main checkout — rather than, say, committing the registry
 * — is the only option that keeps private consumer paths out of this public
 * repo, which is the whole reason the file is gitignored.
 *
 * @returns {Array<{path:string, source:'running-checkout'|'main-checkout'}>}
 */
export function localRegistryCandidates() {
  return registryCandidatesFor(import.meta.dirname, REPO_ROOT, SIBLING_ANCHOR);
}

/**
 * Pure core of {@link localRegistryCandidates}, split out for the same reason
 * `mainCheckoutRoot` is: it can then be driven over fixture directories, where
 * the alternative — creating a real git worktree and re-importing this module
 * inside it — would test the module loader as much as the layout rules.
 *
 * @param {string} libDir         directory this module runs from (`scripts/lib`)
 * @param {string} repoRoot       root of the checkout it was loaded from
 * @param {string} siblingAnchor  the main checkout (equals `repoRoot` outside a worktree)
 */
function registryCandidatesFor(libDir, repoRoot, siblingAnchor) {
  const candidates = [
    { path: path.join(libDir, LOCAL_REGISTRY_BASENAME), source: 'running-checkout' },
  ];
  // Only when they differ — in the main checkout the two ARE the same file, and
  // a duplicate candidate would make `localRegistryStatus` report a
  // main-checkout fallback on a run that never fell back, which is a lie in the
  // one line added to make this visible.
  if (siblingAnchor !== repoRoot) {
    candidates.push({
      path: path.join(siblingAnchor, 'scripts', 'lib', LOCAL_REGISTRY_BASENAME),
      source: 'main-checkout',
    });
  }
  return candidates;
}

/**
 * Which registry the merged list was actually built from.
 *
 * Exported so `sync-to-repos.mjs` can SAY where the target list came from. A
 * "N/N reached" line is true by construction — it counts the list it was handed
 * — so it can never report a list that was silently short. Naming the source is
 * what makes the difference visible.
 *
 * @returns {{path:string|null, source:'running-checkout'|'main-checkout'|'absent'}}
 */
export function localRegistryStatus({ candidates, exists = fs.existsSync } = {}) {
  for (const c of candidates ?? localRegistryCandidates()) {
    if (exists(c.path)) return c;
  }
  return { path: null, source: 'absent' };
}

/**
 * Local, GITIGNORED override for private/corporate consumers that must NOT be
 * named in this public repo. Create `scripts/lib/consumer-repos.local.json` on
 * the dev machine (see consumer-repos.local.example.json). Shape:
 *   { "repos": [ { "name": "...", "alias": "work", "path": "../audit-loop" } ] }
 * `path` may be absolute or relative to the repo root. Never committed.
 *
 * Found via {@link localRegistryCandidates}, so a linked worktree inherits the
 * main checkout's registry instead of silently resolving fewer consumers.
 * @returns {Array<{name:string,alias:string,path:string}>}
 */
function loadLocalRepos() {
  const { path: localPath, source } = localRegistryStatus();
  if (source === 'absent') return [];
  try {
    const raw = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    const entries = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.repos) ? raw.repos : null);
    if (entries === null) {
      throw new Error('expected an array, or an object with a `repos` array');
    }
    // VALIDATE, never filter. The previous `.filter(e => e && e.name && e.alias
    // && e.path)` was the same silent-omission defect as swallowing a parse
    // error, one layer in: a structurally-wrong-but-valid-JSON entry (a typo'd
    // key, a missing `alias`) vanished without a word, and the operator's private
    // consumer simply never got synced while the run exited 0. If the file is
    // there, every entry in it must be usable or the run stops.
    return entries.map((e, i) => {
      const missing = ['name', 'alias', 'path'].filter((k) => !e || !e[k]);
      if (missing.length) {
        throw new Error(`entry #${i} is missing required field(s): ${missing.join(', ')}`);
      }
      // Validated, not defaulted: a typo'd `"merge": "manul"` silently reading as 'auto' is the wine#1380 incident again.
      if (e.merge !== undefined && !MERGE_POLICIES.includes(e.merge)) {
        throw new Error(`entry #${i} has merge ${JSON.stringify(e.merge)} — expected one of ${MERGE_POLICIES.join(', ')}`);
      }
      // An expected exporter: a consumer whose store CES cannot reach pushes a redacted summary instead. Validated,
      // never defaulted — a typo'd cadence read as 'weekly' would make an on-demand consumer look permanently stale.
      let telemetry;
      if (e.telemetry !== undefined) {
        const t = e.telemetry;
        if (!t || typeof t.alias !== 'string' || !/^[a-z0-9-]{1,32}$/.test(t.alias)) {
          throw new Error(`entry #${i} has an invalid telemetry.alias — expected [a-z0-9-]{1,32}`);
        }
        if (!TELEMETRY_CADENCES.includes(t.cadence)) {
          throw new Error(`entry #${i} has telemetry.cadence ${JSON.stringify(t.cadence)} — expected one of ${TELEMETRY_CADENCES.join(', ')}`);
        }
        telemetry = { alias: t.alias, cadence: t.cadence };
      }
      return {
        ...(e.merge !== undefined ? { merge: e.merge } : {}),
        // Opt-in: `hooks:install` adds the commit-msg hook only where this is true (lib/commit-msg-hook.mjs).
        ...(e.stripAiCoAuthors !== undefined ? { stripAiCoAuthors: e.stripAiCoAuthors === true } : {}),
        ...(telemetry ? { telemetry } : {}),
        name:  String(e.name),
        alias: String(e.alias),
        // Relative entries anchor to the main checkout for the same reason
        // BASE_REPOS does: the operator wrote "../my-repo" meaning a sibling of
        // their checkout, not of whichever worktree loaded this module.
        path:  path.isAbsolute(e.path) ? e.path : path.resolve(SIBLING_ANCHOR, e.path),
      };
    });
  } catch (err) {
    // FAIL CLOSED. This file only exists because a developer deliberately
    // created it to register a private/corporate consumer, so "ignore it and
    // carry on" turns an explicitly-configured target into one that silently
    // vanishes from `npm run sync`, `hooks:install` and every other consumer of
    // this list — a green run that skipped the repo the operator most cared
    // about. A stderr line does not fix that: the exit code still says success.
    //
    // The file is absent on almost every machine, so this throw is unreachable
    // in the common case; when it does fire, the operator wanted to know.
    throw new Error(
      `consumer-repos.local.json is present but unreadable/malformed: ${err.message}\n`
      + `  ${localPath}\n`
      + '  Fix or delete it — refusing to run with a private consumer set silently omitted.',
    );
  }
}

/**
 * Local entries win on alias/name collision (the registry's one identity rule) so a developer can repoint a base. A repoint that
 * declares no `merge` inherits the base entry's policy: repointing wine must not quietly turn its manual-merge rule back into
 * auto-merge. Only an explicit `merge` in the operator's own local file changes it. PURE.
 * @param {ReadonlyArray<object>} base
 * @param {ReadonlyArray<object>} local
 * @returns {object[]}
 */
function mergeRegistries(base, local) {
  // ONE identity resolution, used for both replacement and inheritance: each local entry names at most one base entry, and each
  // base entry is repointed by at most one local entry. Anything else is ambiguous and refused like any malformed registry —
  // guessing which entry a collision meant is how a policy gets silently dropped.
  const matches = (a, b) => a.alias === b.alias || a.name === b.name;
  const refuse = (why) => { throw new Error(`consumer-repos.local.json: ${why} — refusing to guess which consumer is meant`); };
  const merged = [...base];
  const repointed = new Set();
  local.forEach((l, i) => {
    if (local.slice(0, i).some((o) => matches(o, l))) refuse(`entry #${i} ("${l.alias}"/"${l.name}") collides with an earlier local entry`);
    const hits = base.filter((b) => matches(b, l));
    if (hits.length > 1) refuse(`entry #${i} matches ${hits.length} registered consumers (${hits.map((b) => b.alias).join(', ')})`);
    const [b] = hits;
    if (b && repointed.has(b)) refuse(`entry #${i} repoints "${b.alias}", which an earlier local entry already repoints`);
    // A repoint inherits the base entry's policies unless it declares its own.
    const inherited = Object.fromEntries(['merge', 'stripAiCoAuthors'].filter((k) => l[k] === undefined && b?.[k] !== undefined).map((k) => [k, b[k]]));
    const entry = Object.keys(inherited).length ? { ...l, ...inherited } : l;
    if (b) { repointed.add(b); merged[merged.indexOf(b)] = entry; } else merged.push(entry);
  });
  assertAliasesValid(merged);
  return merged;
}

/**
 * Aliases are the ONLY consumer label the population line prints (a repo name is what a
 * private organisation would not want published), so each must be a bounded token and unique.
 * Thrown, never filtered: a dropped entry is a consumer that vanishes from the fan-out.
 *
 * @param {ReadonlyArray<{alias?: unknown}>} entries
 */
export function assertAliasesValid(entries) {
  const seen = new Set();
  entries.forEach((e, i) => {
    if (typeof e?.alias !== 'string' || !/^[a-z0-9-]{1,32}$/.test(e.alias)) {
      throw new Error(`consumer registry entry #${i} has an invalid alias ${JSON.stringify(e?.alias)} — expected [a-z0-9-]{1,32}`);
    }
    // `self` and `sibling-<n>` are the population line's own labels for repos with no registry alias; a registry alias
    // equal to one would let a policy-private consumer be mistaken for (or hide behind) an anonymous label.
    if (e.alias === 'self' || /^sibling-\d+$/.test(e.alias)) {
      throw new Error(`consumer registry alias "${e.alias}" is reserved ("self", "sibling-<n>") — pick another`);
    }
    if (seen.has(e.alias)) throw new Error(`consumer registry alias "${e.alias}" is used by more than one entry — refusing to guess which consumer is meant`);
    seen.add(e.alias);
  });
}

export const CONSUMER_REPOS = Object.freeze(mergeRegistries(BASE_REPOS, loadLocalRepos()).map((r) => Object.freeze(r)));

/**
 * The expected exporters: every registered consumer that declares a `telemetry` block. PURE.
 * Two consumers may not share an export alias (the reader attributes a file by its directory name).
 *
 * @param {ReadonlyArray<{telemetry?: {alias: string, cadence: string}}>} [repos]
 * @returns {Array<{alias: string, cadence: 'weekly'|'on-demand'}>}
 */
export function expectedExporters(repos = CONSUMER_REPOS) {
  const out = [];
  for (const r of repos) {
    if (!r.telemetry) continue;
    if (out.some((o) => o.alias === r.telemetry.alias)) throw new Error(`two consumers declare the telemetry alias "${r.telemetry.alias}" — refusing to guess which a file belongs to`);
    out.push({ alias: r.telemetry.alias, cadence: r.telemetry.cadence });
  }
  return out;
}

/**
 * Who merges a registered consumer's sync PR: the entry's `merge` field, `'auto'` when absent.
 * @param {{merge?: string}|null|undefined} entry
 * Fails CLOSED on any other value, whatever built the entry: an unrecognised policy read as 'auto' is wine#1380 again.
 * @returns {'auto'|'manual'}
 * @throws {Error} on a `merge` value that is not one of MERGE_POLICIES
 */
export function mergePolicyOf(entry) {
  if (entry?.merge === undefined) return 'auto';
  if (!MERGE_POLICIES.includes(entry.merge)) throw new Error(`consumer "${entry.name ?? '?'}" has merge ${JSON.stringify(entry.merge)} — expected one of ${MERGE_POLICIES.join(', ')}`);
  return entry.merge;
}

/** @returns {string[]} the alias values, useful for CLI help text */
export function consumerAliases() {
  return CONSUMER_REPOS.map(r => r.alias);
}

/**
 * Resolve a `--target <name>` arg to the matching repo entry.
 * Accepts either alias (`wine`) or full name (`wine-cellar-app`).
 *
 * @param {string|null} target
 * @returns {ReadonlyArray<{name:string,alias:string,path:string}>}
 */
export function resolveTargets(target) {
  if (!target) return CONSUMER_REPOS;
  return CONSUMER_REPOS.filter(r => r.alias === target || r.name === target);
}

/** Is `p` the same directory as `root`, or inside it? Both must be REAL paths. */
function isAtOrInside(p, root) {
  const rel = path.relative(root, p);
  // '' means identical. A `..` prefix means outside. `path.isAbsolute` catches a
  // different drive on Windows. Crucially this is NOT a string `startsWith`,
  // which would wrongly claim `<root>-other` is inside `<root>`.
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve an operator-supplied `--target-path <dir>` into the same identity
 * triple the registry yields, so the sync loop cannot tell the two apart.
 *
 * `CONSUMER_REPOS` is the MAINTAINER'S convenience list ("sync all my repos"),
 * not a gate on who may install — this is the function that makes the bundle
 * distributable to anyone. It returns **only** `{name, alias, path}`; the
 * deployment fields (`files`, `unresolved`) are added by `decorateTarget` in
 * sync-to-repos.mjs, which is the single construction site both target sources
 * flow through. That is what prevents an ad-hoc target from drifting from a
 * registered one — one construction site, not two matching field lists.
 *
 * ## Security contract
 *
 * **S1 — canonicalise before deciding (INC-001).** `fs.realpathSync` runs first
 * and every subsequent check, and every downstream write, uses the canonical
 * result. INC-001's recorded lesson is exactly this: a lexically innocent name
 * can resolve somewhere else entirely, so classification must follow resolution.
 * An unresolvable path is a hard error — never a best-effort write.
 *
 * **S2 — refuse this repo and anything inside it.** Syncing the bundle onto
 * itself would run the rewriter over source files in place, converting them to
 * consumer layout silently and destructively. Compared on real paths via
 * `path.relative`, not string prefixes.
 *
 * **S3b — eligibility.** Must exist and be a directory. An EMPTY writable
 * directory is valid: the sync creates `.claude/` and `scripts/.claude-skills/`
 * itself, and a fresh repo is the normal first-install case. A missing
 * `.git`/`package.json` WARNS rather than rejects — a non-Node consumer
 * legitimately has no `package.json` (the Tier-2 path `classifyConsumerRuntime`
 * models, which gets a private runtime).
 *
 * @param {string} rawPath operator-supplied path, absolute or cwd-relative
 * @param {{warn?: (msg: string) => void}} [opts]
 * @returns {{name: string, alias: null, path: string}}
 * @throws {Error} on a missing, non-existent, non-directory, or contained path
 */
export function resolveAdHocTarget(rawPath, { warn } = {}) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error('--target-path requires a directory path');
  }

  // S1: resolve FIRST. Everything below reasons about `real`, never `rawPath`.
  let real;
  try {
    real = fs.realpathSync(path.resolve(rawPath.trim()));
  } catch (err) {
    throw new Error(
      err.code === 'ENOENT'
        ? `--target-path does not exist: ${rawPath}`
        : `--target-path could not be resolved (${err.code}): ${rawPath}`,
    );
  }

  if (!fs.statSync(real).isDirectory()) {
    throw new Error(`--target-path is not a directory: ${real}`);
  }

  // S2: on the canonical path, so a symlink into the source tree is caught here
  // rather than discovered mid-write.
  assertNotSourceRepo(real, '--target-path');

  // S3b: advisory only.
  if (warn && !fs.existsSync(path.join(real, '.git')) && !fs.existsSync(path.join(real, 'package.json'))) {
    warn(`${real} has no .git or package.json — syncing anyway; is this the repo you meant?`);
  }

  return { name: path.basename(real), alias: null, path: real };
}

/**
 * Refuse a sync destination that is this repo, or inside it.
 *
 * Extracted so REGISTERED targets get the identical guarantee. An earlier
 * revision applied it only to `--target-path`, which meant two targets naming
 * the same directory received materially different safety depending on which
 * flag produced them — and the registry is not automatically trustworthy: its
 * local half (`consumer-repos.local.json`) is an operator-authored file whose
 * `path` is used verbatim. A guarantee that depends on how a value arrived
 * rather than on what it is will eventually be routed around.
 *
 * @param {string} realPath a CANONICAL path (caller must have realpath'd it)
 * @param {string} label how the operator named this target, for the message
 * @throws {Error}
 */
export function assertNotSourceRepo(realPath, label) {
  for (const src of sourceRepoRoots()) {
    if (isAtOrInside(realPath, src)) {
      throw new Error(
        `${label} resolves inside the source repo (${src}): ${realPath}\n`
        + '  Syncing the bundle onto itself would rewrite source files into consumer '
        + 'layout in place. Pick a different repo.',
      );
    }
  }
}

/**
 * Every root a sync must refuse: the checkout this module runs from, plus the
 * MAIN checkout when they differ.
 *
 * One root was sufficient while the sibling anchor and the guard anchor were
 * the same value. They are not, from a worktree — consumer paths now resolve
 * against the main checkout while `sourceRepoRoot()` is the worktree — so a
 * registry entry naming the main checkout would have passed a guard that only
 * knew about the worktree. Widening the set here rather than repointing
 * `sourceRepoRoot()` keeps the running checkout refused too; both are source,
 * and a rewrite-in-place into either is equally destructive.
 *
 * The main root is canonicalised best-effort: it is an ADDITIONAL refusal, so
 * a resolution failure must not take the primary one down with it. The primary
 * root still throws when it cannot be canonicalised (`sourceRepoRoot`).
 *
 * Known limit, unchanged by this: a linked worktree created OUTSIDE the main
 * checkout is not in this set. Worktrees under `<main>/` (git's default and
 * this repo's layout) are covered transitively by the main root.
 *
 * @returns {string[]} canonical roots, deduped
 */
export function sourceRepoRoots() {
  const roots = [sourceRepoRoot()];
  if (SIBLING_ANCHOR !== REPO_ROOT) {
    try {
      const main = fs.realpathSync(SIBLING_ANCHOR);
      if (!roots.includes(main)) roots.push(main);
    } catch { /* additive only — never weakens the primary refusal */ }
  }
  return roots;
}

/**
 * Canonicalise + containment-check a REGISTERED target's path.
 *
 * Registry entries are allowed not to exist (the sync loop reports and skips
 * them), so a missing directory returns `null` rather than throwing — but any
 * entry that DOES exist is held to the same S1/S2 standard as an ad-hoc target.
 *
 * @param {{name: string, alias: string|null, path: string}} entry
 * @returns {{name: string, alias: string|null, path: string}|null} canonicalised entry, or null if absent
 * @throws {Error} if the entry resolves into the source repo
 */
export function canonicaliseRegistryTarget(entry) {
  let real;
  try {
    real = fs.realpathSync(path.resolve(entry.path));
  } catch {
    return null;   // absent — the caller reports and skips
  }
  assertNotSourceRepo(real, `consumer "${entry.name}"`);
  return { ...entry, path: real };
}

/**
 * Internal seams exposed for tests. Underscore-prefixed per this repo's
 * convention (file-io.mjs, shared.mjs, anthropic-client.mjs).
 *
 * `mainCheckoutRoot` is pure with respect to its argument, so it can be driven
 * over fixture directories — the alternative (creating a real git worktree and
 * re-importing this module inside it) would test the module loader as much as
 * the layout rules.
 */
export const _internals = {
  mainCheckoutRoot, SIBLING_ANCHOR, REPO_ROOT, LOCAL_REGISTRY_BASENAME, registryCandidatesFor, mergeRegistries,
};
