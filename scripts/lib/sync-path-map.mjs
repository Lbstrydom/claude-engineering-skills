/**
 * @fileoverview Bidirectional path mapper for consumer-repo tooling isolation.
 *
 * Pure functions, no I/O. Decides where each source-repo-relative path lands
 * in a consumer repo and supports the inverse lookup for migration tooling.
 *
 * Default rule: `scripts/<rest>` → `scripts/.claude-skills/<rest>`.
 * Explicit exceptions (closed set, plan §2 KD #3):
 *   - `scripts/.sync-manifest.json` stays at its canonical path
 *   - `scripts/hydrate-bootstrap.mjs` (source) ↔ `.audit-loop/hydrate-bootstrap.mjs` (consumer, tracked)
 *   - `supabase/migrations/*.sql` (source) ↔ `.audit-loop/migrations/*.sql` (consumer)
 *   - `.claude/skills/...`, `.claude/hooks/...`, `.claude/agents/ces-*`, `.claude/settings.json`,
 *     `.vscode/mcp.json`, `.github/prompts/*.prompt.md` all stay at their
 *     canonical paths (content may be rewritten — different concern).
 *
 * Round-trip invariant: destRelToSourceRel(sourceRelToDestRel(p)) === p
 * for every path the sync handles. Property-tested in sync-path-map.test.mjs.
 *
 * @module scripts/lib/sync-path-map
 */

export const LAYOUT_CONSTANTS = Object.freeze({
  CONSUMER_TOOLING_DIR: 'scripts/.claude-skills',
  MIGRATIONS_SRC_PREFIX: 'supabase/migrations/',
  MIGRATIONS_DEST_PREFIX: '.audit-loop/migrations/',
  // Synced skills land here, tracked in the consumer. A skill upstream renames or removes is RETIRED through the same
  // probe-gated gc as a migration (unedited -> deleted, edited -> held); a consumer's own skills are never in the manifest.
  SKILLS_DEST_PREFIX: '.claude/skills/',
  // The Coordinator and Worker agents (docs/plans/skills-on-vscode.md §2.4). `ces-` only, so a consumer's own agents are
  // never ours; a retired one goes through the same probe-gated gc as a skill.
  AGENTS_DEST_PREFIX: '.claude/agents/ces-',
  // The `--adopt` schema contract. Lives under `tests/fixtures/` in this repo
  // because that is where it is generated and asserted, but it is a RUNTIME
  // asset for consumers — `runAdopt` hard-aborts without it, so `--adopt` (the
  // documented one-time bootstrap for a pre-provisioned DB) was structurally
  // unavailable in every consumer repo: `tests/` is not in the sync closure.
  // Lands beside the migrations, audit-loop-private, for the same reason they
  // do — a consumer's own `supabase/` must not absorb audit-loop assets.
  EXPECTED_SCHEMA_SRC: 'tests/fixtures/expected-schema.json',
  EXPECTED_SCHEMA_DEST: '.audit-loop/expected-schema.json',
  // The own-model telemetry coverage config (floors per capture column). Read by
  // `own-model-coverage.mjs`, which ships so a consumer can check its OWN store.
  // Same shape as the schema fixture above: a repo-root dotfile here, audit-loop-private
  // under `.audit-loop/` there, upstream-exclusive (replaced, never merged).
  OWN_MODEL_COVERAGE_SRC: '.own-model-coverage.json',
  OWN_MODEL_COVERAGE_DEST: '.audit-loop/own-model-coverage.json',
  // The consumer `skills:hydrate` bootstrap (scripts/hydrate-bootstrap.mjs). It must run in a fresh
  // linked worktree, where the gitignored tooling dir does not exist, so it lands TRACKED beside the
  // migrations: the consumer commits it, every worktree gets it, and the sync updates it. Its
  // package.json entry is one line that never changes (docs/plans/consumer-hydrate-bootstrap-hardening.md).
  HYDRATE_BOOTSTRAP_SRC: 'scripts/hydrate-bootstrap.mjs',
  HYDRATE_BOOTSTRAP_DEST: '.audit-loop/hydrate-bootstrap.mjs',
  MANIFEST_PATH: 'scripts/.sync-manifest.json',
  MARKER_BEGIN: '# managed-by:claude-engineering-skills-sync — DO NOT EDIT INSIDE',
  MARKER_END: '# /managed-by:claude-engineering-skills-sync',
  GITIGNORE_PATH: '.gitignore',
  GITATTRIBUTES_PATH: '.gitattributes',
  IN_PROGRESS_JOURNAL: 'scripts/.sync-in-progress.json',
  // High-water mark of the last ownership record we wrote. Deliberately lives
  // INSIDE the tooling dir, which is gitignored in every consumer: the manifest
  // it shadows is a TRACKED file, so a merge/reset/checkout can roll that
  // manifest backwards while the gitignored files it owns survive — the whole
  // failure this watermark exists to detect. A watermark that git can revert
  // would be reverted by the same operation and detect nothing.
  //
  // Never appears in the manifest, so the GC pass (which iterates prior
  // manifest keys only) cannot delete it.
  // See docs/plans/sync-ownership-from-content.md.
  OWNERSHIP_WATERMARK: 'scripts/.claude-skills/.sync-watermark.json',
  // Per-consumer exclusion: one sync at a time writes into a given consumer (lib/sync-consumer-io.mjs
  // acquireConsumerLock). Inside the gitignored tooling dir, never in a manifest, so GC cannot delete it.
  SYNC_LOCK: 'scripts/.claude-skills/.sync.lock',
  // The private audit runtime a repo without a root package.json gets, relative to CONSUMER_TOOLING_DIR.
  // Never in a manifest: gate 2C exempts them only when the package.json there is the runtime's own
  // (install/runtime-home.mjs).
  PRIVATE_RUNTIME_ENTRIES: Object.freeze([
    'package.json', 'package-lock.json', '.npmrc', 'node_modules', '.runtime-staging', '.runtime-previous',
  ]),
});

/** Tracked destinations the sync owns by manifest record, so an upstream removal retires them (lib/sync-gc.mjs). */
export const RETIRE_PREFIXES = Object.freeze([
  LAYOUT_CONSTANTS.MIGRATIONS_DEST_PREFIX,
  LAYOUT_CONSTANTS.SKILLS_DEST_PREFIX,
  LAYOUT_CONSTANTS.AGENTS_DEST_PREFIX,
]);

/**
 * Is this source path a JSON file whose destination is the CONSUMER'S OWN config namespace (`.claude/settings.json`,
 * `.vscode/mcp.json`, `.windowed-views.json`, the manifest)? Those, and only those, are merged with the consumer's
 * content. A JSON file the layout RELOCATES (`scripts/lib/oss-call-policy.json`, `.audit-loop/expected-schema.json`) is
 * upstream-exclusive: it is replaced, so a key upstream deletes is actually deleted downstream. Derived from the layout
 * map itself, so a newly relocated JSON asset is upstream-exclusive by default with no list to forget.
 *
 * @param {string} srcRel
 * @returns {boolean}
 */
export function isCoOwnedJsonDest(srcRel) {
  return typeof srcRel === 'string' && srcRel.endsWith('.json') && sourceRelToDestRel(srcRel) === normalise(srcRel);
}

/**
 * The consumer-owned files into which the sync writes a MANAGED BLOCK, rather
 * than copying a destination.
 *
 * Both are tracked in a consumer and neither is a sync destination, so NEITHER
 * source of `createUpstreamOwnershipOracle` (git-ignore state ∪ the committed
 * `scripts/.sync-owned.json`) can see them — the same structural hole
 * `EXTRA_SYNC_ARTIFACTS` closes for the receipt and the sidecar. Measured
 * 2026-11-14: `classifyRepo` reported a sync-written `.gitattributes` and
 * `.gitignore` as "changes that are not sync output", and `planBaseLag` read
 * that as the human's own work and refused the consumer — two independent
 * holds deadlocking a sync that itself rewrites both files.
 *
 * Ownership of the PATH is not ownership of the BYTES: everything outside the
 * markers is the consumer's. The narrow question — is the diff from the base
 * confined to the managed block? — is `classifyGitignoreTransition`
 * (`sync-gitignore.mjs`), which already existed for `.gitignore` alone and is
 * now asked of both. Listed here, from the module that owns the layout, so the
 * two spellings cannot drift apart in the writers and the readers.
 */
export const MANAGED_BLOCK_FILES = Object.freeze([
  LAYOUT_CONSTANTS.GITIGNORE_PATH,
  LAYOUT_CONSTANTS.GITATTRIBUTES_PATH,
]);

/**
 * Is this consumer-relative path one the sync mutates by managed block?
 * Compared case-insensitively on normalised separators, the same comparison
 * contract the ownership sidecar advertises.
 *
 * @param {string} relPath
 * @returns {boolean}
 */
export function isManagedBlockFile(relPath) {
  const key = String(relPath ?? '').split('\\').join('/').replace(/^\.\//, '').toLowerCase();
  return MANAGED_BLOCK_FILES.some((p) => p.toLowerCase() === key);
}

const STAYS_AT_CANONICAL_PATH_PREFIXES = [
  '.claude/skills/',
  '.claude/hooks/',
  LAYOUT_CONSTANTS.AGENTS_DEST_PREFIX,
  '.github/prompts/',
  '.vscode/',
];

const STAYS_AT_CANONICAL_PATH_EXACT = new Set([
  '.claude/settings.json',
  '.vscode/mcp.json',
  '.mcp.json',
  LAYOUT_CONSTANTS.MANIFEST_PATH,
]);

export function normalise(p) {
  return String(p).replace(/\\/g, '/');
}

/**
 * Is this source path one that stays at its canonical path on the consumer
 * side (i.e. the explicit exceptions row of the path-mapping table)?
 *
 * @param {string} sourceRel
 * @returns {boolean}
 */
export function isExplicitException(sourceRel) {
  const p = normalise(sourceRel);
  if (STAYS_AT_CANONICAL_PATH_EXACT.has(p)) return true;
  for (const prefix of STAYS_AT_CANONICAL_PATH_PREFIXES) {
    if (p.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Map a source-repo-relative path to its consumer-repo-relative destination.
 * Returns the input unchanged for paths that don't match any rule (passthrough),
 * letting unmapped surfaces flow through without behavioural change.
 *
 * **Contract — bijectivity restricted to legal source paths.** The forward
 * map is bijective on inputs that are valid SOURCE paths (i.e. files that
 * actually exist under the source layout: `scripts/<X>`, `supabase/migrations/<X>`,
 * canonical exceptions). The defensive no-op for an input already under
 * `scripts/.claude-skills/` makes the function TOTAL but NOT globally injective:
 * `scripts/foo` and `scripts/.claude-skills/foo` both map to
 * `scripts/.claude-skills/foo`. The no-op exists so a buggy caller that
 * accidentally passes a destination path doesn't get a double-prefix; sync
 * iteration only ever passes source paths so the non-injectivity is
 * unreachable in production. Round-trip
 * `destRelToSourceRel(sourceRelToDestRel(p)) === p` holds for every legal
 * source p — tested in tests/sync-path-map.test.mjs.
 *
 * @param {string} sourceRel
 * @returns {string}
 */
export function sourceRelToDestRel(sourceRel) {
  const p = normalise(sourceRel);

  if (isExplicitException(p)) return p;

  if (p === LAYOUT_CONSTANTS.EXPECTED_SCHEMA_SRC) {
    return LAYOUT_CONSTANTS.EXPECTED_SCHEMA_DEST;
  }

  if (p === LAYOUT_CONSTANTS.OWN_MODEL_COVERAGE_SRC) {
    return LAYOUT_CONSTANTS.OWN_MODEL_COVERAGE_DEST;
  }

  if (p === LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC) {
    return LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST;
  }

  if (p.startsWith(LAYOUT_CONSTANTS.MIGRATIONS_SRC_PREFIX)) {
    return LAYOUT_CONSTANTS.MIGRATIONS_DEST_PREFIX +
      p.slice(LAYOUT_CONSTANTS.MIGRATIONS_SRC_PREFIX.length);
  }

  if (p.startsWith('scripts/')) {
    const tail = p.slice('scripts/'.length);
    // Already-migrated paths (in case caller passes a dest path by mistake) — no-op.
    if (tail.startsWith('.claude-skills/')) return p;
    return `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${tail}`;
  }

  return p;
}

/**
 * Inverse of sourceRelToDestRel: map a consumer destination path back to the
 * source path that produced it. Used by the migration tooling and by the
 * verifier (which only sees destination paths in the consumer's manifest).
 *
 * @param {string} destRel
 * @returns {string}
 */
export function destRelToSourceRel(destRel) {
  const p = normalise(destRel);

  if (isExplicitException(p)) return p;

  // Checked BEFORE the migrations prefix: both live under `.audit-loop/`, and
  // this is an exact path, not a prefix — order keeps the round-trip total.
  if (p === LAYOUT_CONSTANTS.EXPECTED_SCHEMA_DEST) {
    return LAYOUT_CONSTANTS.EXPECTED_SCHEMA_SRC;
  }

  if (p === LAYOUT_CONSTANTS.OWN_MODEL_COVERAGE_DEST) {
    return LAYOUT_CONSTANTS.OWN_MODEL_COVERAGE_SRC;
  }

  if (p === LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST) {
    return LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC;
  }

  if (p.startsWith(LAYOUT_CONSTANTS.MIGRATIONS_DEST_PREFIX)) {
    return LAYOUT_CONSTANTS.MIGRATIONS_SRC_PREFIX +
      p.slice(LAYOUT_CONSTANTS.MIGRATIONS_DEST_PREFIX.length);
  }

  const isolatedPrefix = `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/`;
  if (p.startsWith(isolatedPrefix)) {
    return `scripts/${p.slice(isolatedPrefix.length)}`;
  }

  return p;
}

export const _internals = {
  normalise,
  STAYS_AT_CANONICAL_PATH_PREFIXES,
  STAYS_AT_CANONICAL_PATH_EXACT,
};
