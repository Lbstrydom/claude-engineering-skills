// Hydrate, then ask fleet: the "synced tooling has no bundle stamp" warning in
// every hydrated worktree of a consumer whose main checkout HAS the stamp.
//
// Root cause (measured 2026-11-28 on one machine): the paths agree — hydrate
// writes `scripts/.sync-manifest.json` and fleet reads it. The consumers'
// `package.json` `skills:hydrate` was an inline copy of the one-liner from
// BEFORE it copied the stamp, and the sync never edits a consumer's package.json,
// so re-running it (fleet's old remedy) could never stamp the tree.
//
// Each case RUNS the recipe in a real linked worktree, then asks
// `staleBundleWarning` about the copy that landed. Negative control: the
// canonical recipe stamps the tree, and fleet is then silent.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LAYOUT_CONSTANTS } from '../scripts/lib/sync-path-map.mjs';
import { staleBundleWarning } from '../scripts/lib/fleet/bundle-stamp.mjs';
import { CONSUMER_HYDRATE_NPM_SCRIPT, isStamplessRemedy, hydrateStampCapability } from '../scripts/lib/worktree-preflight.mjs';
import { mkdtemp, gitFixtureEnv } from './helpers/fixtures.mjs';
import { PRE_STAMP_HYDRATE_RECIPE } from './helpers/pre-stamp-hydrate-recipe.mjs';

const CANONICAL = JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`)['skills:hydrate'];
// The real retired recipe, verbatim from git history — the classifier recognises it exactly.
const PRE_STAMP = PRE_STAMP_HYDRATE_RECIPE;

const cleanups = [];
after(() => { for (const d of cleanups) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ } });

const git = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', env: gitFixtureEnv() });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};

function consumerWithWorktree(hydrateScript) {
  const base = mkdtemp('stamp-hydrate-');
  cleanups.push(base);
  const main = path.join(base, 'main');
  fs.mkdirSync(path.join(main, 'scripts', '.claude-skills'), { recursive: true });
  git(['init', '-b', 'main'], main);
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) git(['config', k, v], main);
  fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: { 'skills:hydrate': hydrateScript } }, null, 2));
  fs.writeFileSync(path.join(main, '.gitignore'), 'scripts/.claude-skills/\nscripts/.sync-manifest.json\n');
  // The tracked bootstrap the canonical entry runs, as the sync writes and the consumer commits it.
  fs.mkdirSync(path.join(main, '.audit-loop'), { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC), path.join(main, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST));
  git(['add', 'package.json', '.gitignore', LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST], main);
  git(['commit', '-m', 'init'], main);
  // The gitignored synced tree + its stamp, as a sync leaves them in the main checkout.
  fs.writeFileSync(path.join(main, 'scripts', '.claude-skills', 'fleet.mjs'), '// stub\n');
  fs.writeFileSync(path.join(main, 'scripts', '.sync-manifest.json'),
    JSON.stringify({ commitSha: 'abc123def4567890', generatedAt: '2026-11-28T00:00:00Z', repo: 'o/r', branch: 'main', files: { 'scripts/.claude-skills/fleet.mjs': `sha256:${'0'.repeat(64)}` } }));
  const wt = path.join(base, 'wt');
  git(['worktree', 'add', '-b', 'wt', wt], main);
  return { main, wt };
}

/** Run the repo's own skills:hydrate body in the worktree, as `npm run skills:hydrate` would. */
function hydrate(wt) {
  const body = JSON.parse(fs.readFileSync(path.join(wt, 'package.json'), 'utf8')).scripts['skills:hydrate'];
  const r = spawnSync(body, { cwd: wt, shell: true, encoding: 'utf-8', env: gitFixtureEnv() });
  assert.equal(r.status, 0, `hydrate failed: ${r.stderr}`);
  assert.ok(fs.existsSync(path.join(wt, 'scripts', '.claude-skills', 'fleet.mjs')), 'fixture invalid: tooling was not copied');
}

const fleetDir = (wt) => path.join(wt, 'scripts', '.claude-skills');

describe('hydrate, then fleet: the bundle stamp', () => {
  it('a PRE-STAMP recipe leaves the tree stampless, and fleet names the recipe — not a re-run loop', () => {
    assert.equal(isStamplessRemedy(PRE_STAMP), true, 'fixture invalid: the pre-stamp recipe must read as stampless');
    const { wt } = consumerWithWorktree(PRE_STAMP);
    hydrate(wt);
    assert.equal(fs.existsSync(path.join(wt, 'scripts', '.sync-manifest.json')), false, 'the pre-stamp recipe copied the stamp?');
    const w = staleBundleWarning({ scriptDir: fleetDir(wt) });
    assert.ok(w, 'a stampless hydrated tree must say so');
    assert.match(w, /no bundle stamp/);
    assert.match(w, /package\.json "skills:hydrate" copies the tooling but NOT the stamp/);
    assert.match(w, /re-running it will not fix this/);
    assert.doesNotMatch(w, /copy .*sync-manifest/i, 'never advise copying the stamp alone over possibly-older tooling');
  });

  it('negative control: the CANONICAL recipe stamps the tree, and fleet is silent', () => {
    assert.equal(isStamplessRemedy(CANONICAL), false);
    const { wt } = consumerWithWorktree(CANONICAL);
    hydrate(wt);
    assert.ok(fs.existsSync(path.join(wt, 'scripts', '.sync-manifest.json')), 'the canonical recipe did not copy the stamp');
    assert.equal(staleBundleWarning({ scriptDir: fleetDir(wt) }), null);
  });

  it('a tree hydrated before its (canonical) hydrator copied the stamp says THAT, and re-running fixes it', () => {
    const { wt } = consumerWithWorktree(CANONICAL);
    // Hydrated once by something that copied only the tooling (the old recipe, since replaced).
    fs.cpSync(path.join(path.dirname(wt), 'main', 'scripts', '.claude-skills'), fleetDir(wt), { recursive: true });
    const w = staleBundleWarning({ scriptDir: fleetDir(wt) });
    assert.match(w, /hydrated before its hydrator copied the stamp, or not since — run npm run skills:hydrate/);
    hydrate(wt);
    assert.equal(staleBundleWarning({ scriptDir: fleetDir(wt) }), null, 'the named remedy must actually clear it');
  });

  it('a file-based hydrator is not judged stampless (its body is not visible)', () => {
    assert.equal(isStamplessRemedy('node scripts/hydrate-skills.mjs'), false);
  });
});

describe('stamp capability is RECOGNITION of published recipes, never a guess', () => {
  it('the retired pre-stamp recipe is stampless; the current canonical stamps', () => {
    assert.equal(hydrateStampCapability(PRE_STAMP), 'stampless');
    assert.equal(hydrateStampCapability(CANONICAL), 'stamps');
  });

  it('one npm-run alias is followed; a loop is not', () => {
    assert.equal(hydrateStampCapability('npm run real', { real: PRE_STAMP }), 'stampless');
    assert.equal(hydrateStampCapability('npm run a', { a: 'npm run b', b: 'npm run a' }), 'unknown');
  });

  it('anything not published is unknown — a lookalike, a split remedy, a shell script, a file-based hydrator', () => {
    const lookalike = PRE_STAMP.replace("console.log('[hydrate] copied '+src)", "console.log('copied')");
    assert.equal(hydrateStampCapability(lookalike), 'unknown', 'a near-copy is not the published recipe');
    assert.equal(hydrateStampCapability(`${PRE_STAMP} && ./hydrate-stamp.sh`), 'unknown');
    assert.equal(hydrateStampCapability('npm run t && npm run s', { t: PRE_STAMP, s: 'echo stamp' }), 'unknown');
    assert.equal(hydrateStampCapability('node scripts/hydrate-skills.mjs'), 'unknown');
  });

  it('a file-based hydrator that copies no stamp: fleet says it cannot verify, never "re-run fixes it"', () => {
    const { wt } = consumerWithWorktree('node scripts/hydrate-skills.mjs');
    fs.cpSync(path.join(path.dirname(wt), 'main', 'scripts', '.claude-skills'), fleetDir(wt), { recursive: true });
    const w = staleBundleWarning({ scriptDir: fleetDir(wt) });
    assert.match(w, /Could not verify that this repo's hydrate script copies scripts\/\.sync-manifest\.json/);
    assert.doesNotMatch(w, /hydrated before its hydrator copied the stamp/);
  });
});
