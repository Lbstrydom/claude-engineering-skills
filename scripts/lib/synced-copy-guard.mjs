/**
 * @fileoverview Is this file a synced or generated copy that must not be edited by hand?
 *
 * Behind `.claude/hooks/synced-copy-guard.mjs`. Ownership in a consumer is the ownership oracle's answer
 * (`upstream-ownership.mjs`), never a second path list; holds are `sync-overrides.mjs`'s. The source repo has no
 * sidecar and tracks `.claude/skills/`, so there "generated" means the source directory `skills/<name>/` exists.
 *
 * A NEW file in a consumer's synced skill folder is allowed on purpose: it is not on the committed list of synced
 * files, so it is the consumer's own and the next sync leaves it alone. `scripts/.claude-skills/` is git-ignored as a
 * whole, so a new file there IS upstream-owned and refused.
 *
 * Reads no target file. Every message carries repo-relative paths only.
 *
 * Plan: docs/plans/synced-copy-edit-guard.md
 *
 * @module scripts/lib/synced-copy-guard
 */
import fs from 'node:fs';
import path from 'node:path';

import { isSourceRepoRoot } from './is-source-repo.mjs';
import { loadOverrides, matchOverride } from './sync-overrides.mjs';
import { comparisonKey, OWNED_SIDECAR_RELATIVE_PATH } from './sync-owned-sidecar.mjs';
import { LAYOUT_CONSTANTS, destRelToSourceRel } from './sync-path-map.mjs';
import { createUpstreamOwnershipOracle } from './upstream-ownership.mjs';

const TOOLING_PREFIX = `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/`;
const SKILLS_PREFIX = LAYOUT_CONSTANTS.SKILLS_DEST_PREFIX;

/** Only a path that is safe in every shell is put inside a copyable command. */
const SHELL_SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

const ALLOW = Object.freeze({ decision: 'allow' });
const unchecked = (relPath, why) => ({
  decision: 'allow',
  warning: `synced-copy guard: ${JSON.stringify(relPath)} was NOT checked (${why}). If it is a synced or generated copy, edit its source instead.`,
});

/** `existsSync` reads "access denied" as "absent"; only a confirmed absence is one here, anything else throws. */
function isPresent(p, stat) {
  try {
    stat(p);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

/** A consumer checkout carries at least one of these; any other repo has no sidecar by design. */
function isConsumerCheckout(repoRoot, stat) {
  return [OWNED_SIDECAR_RELATIVE_PATH, LAYOUT_CONSTANTS.MANIFEST_PATH, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR]
    .some((rel) => isPresent(path.join(repoRoot, rel), stat));
}

/** Source repo: `.claude/skills/<name>/…` is generated when `skills/<name>/` exists. */
function decideInSourceRepo(repoRoot, relPath, stat) {
  const [name, ...rest] = relPath.slice(SKILLS_PREFIX.length).split('/');
  if (rest.length === 0 || !isPresent(path.join(repoRoot, 'skills', name), stat)) return ALLOW;
  const shared = rest[0]?.toLowerCase() === 'references'
    ? `docs/audit/shared-references/${rest.slice(1).join('/')}`
    : null;
  const source = shared && isPresent(path.join(repoRoot, shared), stat) ? shared : `skills/${name}/${rest.join('/')}`;
  return {
    decision: 'deny',
    reason: `Refused: ${relPath} is a generated copy. Edit the source ${source} instead, then run: npm run skills:regenerate`,
  };
}

/** The fragment files a block declaration splices into this SKILL.md, if any. */
function blockNote(blocks, relPath) {
  const from = blocks.filter((b) => comparisonKey(b.path) === comparisonKey(relPath)).map((b) => b.from);
  return from.length ? ` This repo's own block(s) in it come from ${from.join(', ')}: edit those, and the next sync splices them in.` : '';
}

function reportCommand(relPath) {
  const base = 'node scripts/.claude-skills/cross-skill.mjs upstream report --affected-path';
  return SHELL_SAFE_PATH.test(relPath)
    ? `${base} ${relPath}`
    : `${base} THE_PATH (where THE_PATH is ${JSON.stringify(relPath)})`;
}

function consumerDenial(relPath, note) {
  const source = relPath.toLowerCase().startsWith(SKILLS_PREFIX)
    ? `skills/${relPath.slice(SKILLS_PREFIX.length)}`
    : destRelToSourceRel(relPath);
  return {
    decision: 'deny',
    reason: `Refused: ${relPath} is a synced copy, maintained upstream; the next sync overwrites a local edit. `
      + `Fix ${source} in claude-engineering-skills and re-sync. To report it: ${reportCommand(relPath)}${note}`,
  };
}

/**
 * @param {{repoRoot: string, relPath: string}} target `relPath` is forward-slash, relative to `repoRoot`
 * @param {{createOracle?: Function, stat?: Function}} [deps] injected for tests
 * @returns {{decision: 'allow'|'deny', reason?: string, warning?: string}}
 */
export function decideSyncedCopyEdit({ repoRoot, relPath }, deps = {}) {
  const stat = deps.stat ?? fs.statSync;
  const key = comparisonKey(relPath);
  const inSkills = key.startsWith(SKILLS_PREFIX);
  if (!inSkills && !key.startsWith(TOOLING_PREFIX)) return ALLOW;
  // Nothing is synced INTO the source repo, so its tooling folder can only hold a stray or a fixture.
  if (isSourceRepoRoot(repoRoot)) return inSkills ? decideInSourceRepo(repoRoot, relPath, stat) : ALLOW;

  let note = '';
  if (inSkills) {
    const declared = loadOverrides(repoRoot);
    if (declared.errors.length) return unchecked(relPath, '.sync-overrides.json is invalid, so a hold cannot be ruled out');
    if (matchOverride(relPath, declared.overrides)) return ALLOW;
    note = blockNote(declared.blocks, relPath);
  }

  const oracle = (deps.createOracle ?? createUpstreamOwnershipOracle)(repoRoot, [relPath]);
  if (oracle.isUpstreamOwned(relPath)) return consumerDenial(relPath, note);

  // "Not owned" is only an answer when the source that covers this folder spoke.
  const covering = inSkills ? 'sync-sidecar' : 'gitignore';
  if (!oracle.sources.includes(covering) && isConsumerCheckout(repoRoot, stat)) {
    return unchecked(relPath, `the ${covering} ownership source could not answer`);
  }
  return ALLOW;
}
