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
import { staleBundleWarning } from '../scripts/lib/fleet/bundle-stamp.mjs';
import { CONSUMER_HYDRATE_NPM_SCRIPT, isStamplessRemedy } from '../scripts/lib/worktree-preflight.mjs';
import { mkdtemp, gitFixtureEnv } from './helpers/fixtures.mjs';

const CANONICAL = JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`)['skills:hydrate'];
// The pre-stamp shape a consumer still carries: copies the tooling, never names the stamp.
const PRE_STAMP = "node -e \"const{execFileSync}=require('node:child_process'),p=require('node:path'),f=require('node:fs');"
  + "const main=p.dirname(execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim());"
  + "const dir='scripts/.claude-skills';f.cpSync(p.join(main,dir),dir,{recursive:true});console.log('[hydrate] copied')\"";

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
  git(['add', 'package.json', '.gitignore'], main);
  git(['commit', '-m', 'init'], main);
  // The gitignored synced tree + its stamp, as a sync leaves them in the main checkout.
  fs.writeFileSync(path.join(main, 'scripts', '.claude-skills', 'fleet.mjs'), '// stub\n');
  fs.writeFileSync(path.join(main, 'scripts', '.sync-manifest.json'),
    JSON.stringify({ commitSha: 'abc123def4567890', generatedAt: '2026-11-28T00:00:00Z', files: {} }));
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

describe('stamp capability reads the WHOLE remedy, and says unknown when it cannot see', () => {
  it('a split remedy (tooling in one script, stamp in another) stamps — not stampless', async () => {
    const { hydrateStampCapability } = await import('../scripts/lib/worktree-preflight.mjs');
    const scripts = { 'copy-tooling': PRE_STAMP, 'copy-stamp': "node -e \"require('fs').copyFileSync('../m/scripts/.sync-manifest.json','scripts/.sync-manifest.json')\"" };
    assert.equal(hydrateStampCapability('npm run copy-tooling && npm run copy-stamp', scripts), 'stamps');
    assert.equal(hydrateStampCapability('npm run copy-tooling', scripts), 'stampless', 'negative control: without the stamp script it IS stampless');
  });

  it('an inline existence check that merely NAMES the tree is not a copy', async () => {
    const { hydrateStampCapability } = await import('../scripts/lib/worktree-preflight.mjs');
    assert.equal(hydrateStampCapability("node -e \"console.log(require('fs').existsSync('scripts/.claude-skills'))\""), 'unknown');
  });

  it('a file-based hydrator that copies no stamp: fleet says it cannot verify, never "re-run fixes it"', () => {
    const { wt } = consumerWithWorktree('node scripts/hydrate-skills.mjs');
    fs.cpSync(path.join(path.dirname(wt), 'main', 'scripts', '.claude-skills'), fleetDir(wt), { recursive: true });
    const w = staleBundleWarning({ scriptDir: fleetDir(wt) });
    assert.match(w, /Could not verify that this repo's hydrate script copies scripts\/\.sync-manifest\.json/);
    assert.doesNotMatch(w, /hydrated before its hydrator copied the stamp/);
  });
});

describe('stamp capability is conservative: a mention, a shell script or a spawn is not proof', () => {
  it('an existsSync of the stamp beside the tree copy is unknown, not stamps', async () => {
    const { hydrateStampCapability } = await import('../scripts/lib/worktree-preflight.mjs');
    const body = "node -e \"const f=require('fs');f.existsSync('scripts/.sync-manifest.json');f.cpSync('a/scripts/.claude-skills','scripts/.claude-skills',{recursive:true})\"";
    assert.equal(hydrateStampCapability(body), 'unknown');
  });
  it('a tooling copy followed by an opaque shell script is unknown, not stampless', async () => {
    const { hydrateStampCapability } = await import('../scripts/lib/worktree-preflight.mjs');
    assert.equal(hydrateStampCapability(`${PRE_STAMP} && ./hydrate-stamp.sh`), 'unknown');
    assert.equal(hydrateStampCapability(PRE_STAMP), 'stampless', 'negative control: alone it IS stampless');
  });
  it('an inline program that spawns a helper (not git) is unknown', async () => {
    const { hydrateStampCapability } = await import('../scripts/lib/worktree-preflight.mjs');
    const body = "node -e \"const c=require('child_process');require('fs').cpSync('a/scripts/.claude-skills','scripts/.claude-skills',{recursive:true});c.execFileSync('node',['copy-stamp.mjs'])\"";
    assert.equal(hydrateStampCapability(body), 'unknown');
  });
});
