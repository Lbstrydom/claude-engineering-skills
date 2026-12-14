/**
 * @fileoverview `skills:hydrate` — the worktree remedy, and the gate that the
 * remedy actually exists.
 *
 * **The defect these pin (2026-08-14).** Sixteen SKILL.md files carry a
 * worktree-preflight marker telling the reader to run `npm run skills:hydrate`,
 * and `check-worktree-preflight.mjs` enforced that the marker was PRESENT.
 * Nothing enforced that the command it names could RUN — and it could not: no
 * such npm script existed, so following the instruction produced
 * `npm error Missing script`. That is the exact class the marker gate was built
 * to stop (*the instruction ships and the tool does not*), reappearing one
 * level up: in the remedy rather than the subject it remedies.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { gitFixtureEnv } from './helpers/fixtures.mjs';

import {
  planHydration, resolveMainWorktree, resolveExplicitSource, resolveBootstrapPath, runBootstrap, dotGitIsCommonDir, stampNamesCommit,
  SYNCED_TOOLING_DIR, SYNCED_MANIFEST_PATH, SOURCE_ENV_VAR, INSTALL_ARGV, DEFAULT_INSTALL_COMMAND,
} from '../scripts/skills-hydrate.mjs';
import { displayDlx } from '../scripts/lib/package-manager.mjs';
import { MANIFEST_RELATIVE_PATH } from '../scripts/lib/sync-manifest.mjs';
import {
  checkMarkerCommand, checkMarkerRemedies, checkDocumentedRecipes,
  MARKER_BLOCK, PENDING_NOTE_READ_RECIPE, PENDING_NOTE_WRITE_RECIPE,
  CONSUMER_HYDRATE_NPM_SCRIPT, isCircularRemedy, hydrateRecipeVintage, HYDRATE_BOOTSTRAP_DEST, circularHydrateEntry,
} from '../scripts/lib/worktree-preflight.mjs';
import { LAYOUT_CONSTANTS } from '../scripts/lib/sync-path-map.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BOOTSTRAP_SRC = path.join(REPO_ROOT, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC);
const RETIRED_ONE_LINER = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/hydrate/retired-inline-recipe.json'), 'utf8')).body;

const MAIN = path.resolve('/repo');
const WORKTREE = path.resolve('/repo/.claude/worktrees/wt');
const OTHER = path.resolve('/elsewhere/checkout');

describe('planHydration — every branch, without touching a filesystem', () => {
  it('the SOURCE repo is a no-op, not a failure', () => {
    // The runbook's consumer one-liner exits 1 when the tooling tree is absent.
    // Here it is absent BY DESIGN (tooling is tracked at scripts/), so the
    // consumer-shaped script would fail on a repo with nothing to hydrate.
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: MAIN,
      packageName: 'claude-engineering-skills', sourceExists: false,
    });
    assert.equal(p.action, 'noop');
    assert.equal(p.code, 'source-repo');
  });

  it('the consumer MAIN checkout is a no-op that says so — it never re-syncs', () => {
    const p = planHydration({
      cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: true, manifestExists: true,
    });
    // ...but not without the stamp every worktree copies from.
    assert.equal(planHydration({ cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: true }).code, 'no-stamp');
    assert.equal(p.action, 'noop');
    assert.equal(p.code, 'main-checkout');
  });

  it('a PLAIN CLONE with no tooling FAILS instead of reporting "nothing to do"', () => {
    // `actions/checkout` produces a checkout whose git common dir is itself, so
    // it resolves as its own main checkout. Before 2026-09-04 that returned the
    // `main-checkout` no-op with exit 0 while copying nothing, and the next
    // `arch:*` step died on a bare MODULE_NOT_FOUND with nothing tying it back
    // here. A consumer could only make CI run by welding the job to a
    // runner-local checkout named by a repository variable.
    const p = planHydration({
      cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: false,
    });
    assert.equal(p.action, 'fail');
    assert.equal(p.code, 'no-tooling-here');
    assert.match(p.message, /npx github:Lbstrydom\/claude-engineering-skills/);
    assert.match(p.message, /--from/);
  });

  it('an explicit --from source overrides the git-derived one', () => {
    const p = planHydration({
      cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer',
      sourceExists: true, manifestExists: true, explicitSource: OTHER,
    });
    assert.equal(p.action, 'copy');
    assert.ok(p.from.startsWith(OTHER), `${p.from} must come from the explicit source`);
  });

  it('an explicit source works where git can answer nothing at all', () => {
    const p = planHydration({
      cwd: MAIN, mainWorktree: null, packageName: 'some-consumer',
      sourceExists: true, manifestExists: true, explicitSource: OTHER,
    });
    assert.equal(p.action, 'copy');
  });

  it('names --from and the env var when git cannot resolve a source', () => {
    const p = planHydration({
      cwd: MAIN, mainWorktree: null, packageName: 'some-consumer', sourceExists: false,
    });
    assert.equal(p.code, 'no-git');
    assert.match(p.message, /--from/);
    assert.match(p.message, new RegExp(SOURCE_ENV_VAR));
  });

  it('resolveExplicitSource: flag beats env, both resolve to absolute', () => {
    const cwd = MAIN;
    assert.equal(
      resolveExplicitSource(['node', 'x', '--from', 'rel/dir'], { [SOURCE_ENV_VAR]: 'env/dir' }, cwd),
      path.resolve(cwd, 'rel/dir'),
    );
    assert.equal(
      resolveExplicitSource(['node', 'x', '--from=rel/dir'], {}, cwd),
      path.resolve(cwd, 'rel/dir'),
    );
    assert.equal(
      resolveExplicitSource(['node', 'x'], { [SOURCE_ENV_VAR]: 'env/dir' }, cwd),
      path.resolve(cwd, 'env/dir'),
    );
    assert.equal(resolveExplicitSource(['node', 'x'], {}, cwd), null);
  });

  it('a PRESENT but valueless --from is an error, not an absence (audit R5 M2)', () => {
    // Falling back to SKILLS_SOURCE here would hydrate from somewhere other
    // than the operator just named — doing something else silently.
    const env = { [SOURCE_ENV_VAR]: 'env/dir' };
    for (const argv of [
      ['node', 'x', '--from', '--json'],
      ['node', 'x', '--from'],
      ['node', 'x', '--from='],
    ]) {
      assert.throws(() => resolveExplicitSource(argv, env, MAIN), /--from requires a non-empty path/);
    }
  });

  it('stops at the POSIX `--` terminator (audit R5 M6)', () => {
    // After `--`, `--from` is a positional argument by convention, not a flag.
    assert.equal(
      resolveExplicitSource(['node', 'x', '--', '--from', 'rel/dir'], {}, MAIN),
      null,
    );
    // and still reads one BEFORE the terminator
    assert.equal(
      resolveExplicitSource(['node', 'x', '--from', 'rel/dir', '--', 'other'], {}, MAIN),
      path.resolve(MAIN, 'rel/dir'),
    );
  });

  it('a worktree whose main checkout has no tooling FAILS, naming the path', () => {
    // Never a half-populated tree, and never a silent success.
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: false,
    });
    assert.equal(p.action, 'fail');
    assert.equal(p.code, 'no-tooling-in-main');
    assert.match(p.message, /re-sync the main checkout first/);
    assert.ok(p.from.includes('.claude-skills'));
  });

  it('a worktree with tooling in main copies it', () => {
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: true, manifestExists: true,
    });
    assert.equal(p.action, 'copy');
    assert.equal(p.from, path.resolve(MAIN, SYNCED_TOOLING_DIR));
    assert.equal(p.to, path.resolve(WORKTREE, SYNCED_TOOLING_DIR));
  });

  it('THE STAMP TRAVELS WITH THE TREE: the manifest is a second copied item', () => {
    // upstream 5bc7ff30 — hydration copied the tooling and left the provenance
    // behind, so every hydrated worktree ran with readBundleStamp() === null:
    // upstream reports filed as "version unknown", doctor probes unable to run.
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: MAIN, packageName: 'some-consumer',
      sourceExists: true, manifestExists: true,
    });
    assert.deepEqual(p.items.map((i) => i.rel), [SYNCED_TOOLING_DIR, SYNCED_MANIFEST_PATH]);
    assert.ok(p.items.every((i) => i.present));
    assert.equal(p.items[1].from, path.resolve(MAIN, SYNCED_MANIFEST_PATH));
    assert.equal(p.items[1].to, path.resolve(WORKTREE, SYNCED_MANIFEST_PATH));
    assert.equal(p.items[1].recursive, false, 'the manifest is a FILE, not a tree');
    assert.match(p.message, /will copy 2 items/);
  });

  it('A MISSING STAMP FAILS CLOSED (2026-11-28) — it used to copy the tree and warn, exit 0', () => {
    // Two consumers' worktree sessions ran on tooling that could not say which upstream
    // commit it came from; the old plan was a 'copy' with a warning nobody acted on.
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: MAIN, packageName: 'some-consumer',
      sourceExists: true, manifestExists: false,
    });
    assert.equal(p.action, 'fail');
    assert.equal(p.code, 'no-stamp');
    assert.match(p.message, /no bundle stamp at .*re-sync the main checkout first/);
    // negative control: with the stamp present the same facts copy.
    assert.equal(planHydration({ cwd: WORKTREE, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: true, manifestExists: true }).action, 'copy');
  });

  it('the manifest path agrees with sync-manifest.mjs — N copies legal, drift not', () => {
    // skills-hydrate keeps a local literal on purpose: it must run in a tree
    // that may have no node_modules, and sync-manifest.mjs pulls in zod. The
    // agreement is enforced here instead, where both are importable.
    assert.equal(SYNCED_MANIFEST_PATH, MANIFEST_RELATIVE_PATH);
  });

  it('fails rather than guessing when git cannot answer', () => {
    const p = planHydration({
      cwd: WORKTREE, mainWorktree: null, packageName: 'some-consumer', sourceExists: false,
    });
    assert.equal(p.action, 'fail');
    assert.equal(p.code, 'no-git');
  });
});

describe('resolveMainWorktree', () => {
  it('returns the PARENT of the git common dir', () => {
    const run = () => `${MAIN.replace(/\\/g, '/')}/.git\n`;
    assert.equal(resolveMainWorktree(run, () => true), path.resolve(MAIN));
  });

  it('a parent holding SOME .git that is not the common dir is rejected (an unrelated checkout)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-unrelated-'));
    try {
      const env = gitFixtureEnv();
      execFileSync('git', ['init', '-q'], { cwd: root, env }); // root is an unrelated checkout
      const common = path.join(root, 'separate.git');
      fs.mkdirSync(common);
      assert.equal(dotGitIsCommonDir(root, common), false, 'root/.git is not the separate git dir');
      assert.equal(dotGitIsCommonDir(root, path.join(root, '.git')), true, 'control: its own .git is');
      // A symlinked .git (Git supports it) is followed, then compared by real path.
      const linked = path.join(root, 'linked');
      fs.mkdirSync(path.join(linked, '.git-store'), { recursive: true });
      fs.symlinkSync(path.join(linked, '.git-store'), path.join(linked, '.git'), process.platform === 'win32' ? 'junction' : 'dir');
      assert.equal(dotGitIsCommonDir(linked, path.join(linked, '.git')), true, 'symlinked .git');
      assert.equal(dotGitIsCommonDir(linked, path.join(linked, '.git-store')), true, 'same target by real path');
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('returns null when that parent holds no .git (separate-git-dir, bare): cannot say, never a guess', () => {
    const run = () => '/elsewhere/repo.git\n';
    assert.equal(resolveMainWorktree(run, () => false), null);
  });

  it('returns null when git throws, rather than propagating', () => {
    assert.equal(resolveMainWorktree(() => { throw new Error('not a repo'); }), null);
  });
});

describe('checkMarkerRemedies — the gate on the gate', () => {
  it('the block names its command by path, and the path exists here', () => {
    const r = checkMarkerCommand(path.resolve(import.meta.dirname, '..'));
    assert.deepEqual(r, { ok: true, aliases: [], paths: ['scripts/hydrate-bootstrap.mjs'], missingPaths: [] });
  });

  it('fails the retired alias spelling, a missing path, and a block naming no command', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const old = checkMarkerCommand(root, { block: '> Run\n> `npm run skills:hydrate` first' });
    assert.equal(old.ok, false);
    assert.deepEqual(old.aliases, ['npm run skills:hydrate']);
    const gone = checkMarkerCommand(root, { block: '`node scripts/no-such-file.mjs`' });
    assert.equal(gone.ok, false);
    assert.deepEqual(gone.missingPaths, ['scripts/no-such-file.mjs']);
    assert.equal(checkMarkerCommand(root, { block: 'no command here' }).ok, false);
    const good = '`node scripts/hydrate-bootstrap.mjs`';
    assert.equal(checkMarkerCommand(root, { block: good }).ok, true, 'control');
    for (const bad of [
      '`node scripts/check-worktree-preflight.mjs`', // an existing but unrelated script
      '`node scripts/hydrate-bootstrap.mjs-extra`',
      `${good} or \`yarn skills:hydrate\``,
      `${good} or \`npm  run skills:hydrate\``,
    ]) assert.equal(checkMarkerCommand(root, { block: bad }).ok, false, bad);
  });

  it('passes when package.json defines every named script', () => {
    const r = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'node …' } }) });
    assert.deepEqual(r, { ok: true, missing: [], circular: [], stampless: [], outdated: [], bootstrapMissing: [], bootstrapUncommitted: [], bootstrapCommitUnknown: [],
      stampCapability: { 'skills:hydrate': 'unknown' }, checked: ['skills:hydrate'] });
  });

  it('THE CONSUMER SHAPE: a remedy that runs a file inside scripts/.claude-skills/ fails as circular', () => {
    // Field report 2026-11-21: the script existed (existence check green) but lived
    // in the tree it copies, so a fresh worktree died on MODULE_NOT_FOUND.
    for (const body of [
      'node scripts/.claude-skills/skills-hydrate.mjs',
      'node ./scripts/.claude-skills/skills-hydrate.mjs --json',
      'cd . && node scripts/.claude-skills/skills-hydrate.mjs',
      'node scripts\\.claude-skills\\skills-hydrate.mjs',
      'node --no-warnings "scripts/.claude-skills/skills-hydrate.mjs"',
      "node -e \"require('./scripts/.claude-skills/skills-hydrate.mjs')\"",
      'node --import=tsx scripts/.claude-skills/skills-hydrate.mjs',
      'node --require ./preload.js scripts/.claude-skills/skills-hydrate.mjs',
      "node -r ./scripts/.claude-skills/boot.js -e \"console.log(1)\"",
      'node --import=./scripts/.claude-skills/boot.mjs -e "0"',
    ]) {
      const r = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': body } }) });
      assert.equal(r.ok, false, body);
      assert.deepEqual(r.circular, ['skills:hydrate'], body);
      assert.deepEqual(r.missing, [], body);
    }
  });

  it('END TO END: a real package.json on disk with the circular spelling fails the file-backed read', () => {
    // No injected reader: the exact path `check-worktree-preflight` and the doctor
    // probe take against a consumer checkout.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-circ-'));
    try {
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'skills:hydrate': 'node scripts/.claude-skills/skills-hydrate.mjs' } }));
      const bad = checkMarkerRemedies(root);
      assert.equal(bad.ok, false);
      assert.deepEqual(bad.circular, ['skills:hydrate']);
      fs.writeFileSync(path.join(root, 'package.json'), `{${CONSUMER_HYDRATE_NPM_SCRIPT.replace(/^/, '"scripts": {')}}}`);
      const noBootstrap = checkMarkerRemedies(root);
      assert.deepEqual(noBootstrap.bootstrapMissing, ['skills:hydrate'], 'the entry alone cannot run: the file it names is absent');
      fs.mkdirSync(path.join(root, '.audit-loop'));
      fs.copyFileSync(BOOTSTRAP_SRC, path.join(root, HYDRATE_BOOTSTRAP_DEST));
      // Not a git checkout, so commit state is not claimed either way.
      assert.equal(checkMarkerRemedies(root).ok, true, 'the canonical entry with its bootstrap on disk must pass');
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('an INDIRECT remedy (npm run X where X runs the tree) is circular; null/empty bodies are missing, not present', () => {
    const viaIndirect = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'npm run real', real: 'node scripts/.claude-skills/skills-hydrate.mjs' } }) });
    assert.deepEqual(viaIndirect.circular, ['skills:hydrate']);
    for (const body of [null, '', '   ', 42]) {
      const r = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': body } }) });
      assert.deepEqual(r.missing, ['skills:hydrate'], String(body));
    }
    const viaFlag = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'npm run --silent real', real: 'node scripts/.claude-skills/skills-hydrate.mjs' } }) });
    assert.deepEqual(viaFlag.circular, ['skills:hydrate'], 'npm run --silent <name> must still resolve the target');
    const viaGlobalFlag = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'npm --silent run real', real: 'node scripts/.claude-skills/skills-hydrate.mjs' } }) });
    assert.deepEqual(viaGlobalFlag.circular, ['skills:hydrate'], 'npm --silent run <name> must resolve the target');
    // text printed by a self-contained node -e is not a delegation
    const printed = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': "node -e \"console.log('npm run real')\"", real: 'node scripts/.claude-skills/skills-hydrate.mjs' } }) });
    assert.equal(printed.ok, true, 'a node -e payload that merely mentions npm run must not be followed');
    // negative control: a delegating remedy that stays in tracked content is fine.
    const ok = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'npm run real', real: 'node scripts/skills-hydrate.mjs' } }) });
    assert.equal(ok.ok, true);
  });

  it('negative control: the canonical one-liner and a tracked-script remedy are NOT circular', () => {
    // The one-liner names the directory inside `node -e`; it must not be flagged.
    const canonical = JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`)['skills:hydrate'];
    assert.equal(isCircularRemedy(canonical), false);
    assert.equal(isCircularRemedy('node scripts/skills-hydrate.mjs'), false);
    assert.equal(isCircularRemedy(undefined), false);
  });

  it('THE DIRECTION THAT HAD TO FIRE: fails when the named script is absent', () => {
    // This is the state the repo was actually in, undetected, for the marker's
    // whole life. If this assertion cannot go red, the gate is decorative.
    const r = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { other: 'x' } }) });
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, ['skills:hydrate']);
  });

  it('an unreadable package.json reports MISSING, never a pass', () => {
    // Absence of evidence is not evidence the remedy exists.
    const r = checkMarkerRemedies('/x', { readPackageJson: () => { throw new Error('ENOENT'); } });
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, ['skills:hydrate']);
  });

  it('THE REAL REPO satisfies its own marker', () => {
    const r = checkMarkerRemedies(path.resolve(import.meta.dirname, '..'));
    assert.equal(r.ok, true, `package.json is missing: ${r.missing.join(', ')}`);
  });
});

describe('checkDocumentedRecipes — N copies legal, disagreement not', () => {
  const ROOT = path.resolve(import.meta.dirname, '..');

  it('the WRITE recipe is pinned too, not just the read one', () => {
    // Both halves of the handoff are commands now; pinning only one would let
    // the writer drift from the reader again, which is the class this gate owns.
    const r = checkDocumentedRecipes('/x', {
      readFile: (p) => (p.includes('SKILL.md')
        ? `${PENDING_NOTE_READ_RECIPE}\n${PENDING_NOTE_WRITE_RECIPE}`
        : CONSUMER_HYDRATE_NPM_SCRIPT),
    });
    assert.equal(r.ok, true);
    // 2 SKILL.md lines + the hydrate one-liner the mock returns for the runbook.
    assert.equal(r.checked, 3);
  });

  it('THE REAL REPO: every documented copy matches its canonical constant', () => {
    const r = checkDocumentedRecipes(ROOT);
    assert.equal(r.ok, true, `drifted: ${JSON.stringify(r.mismatches)}`);
    // Guards against a vacuous pass: if the markers stop matching anything,
    // `checked` collapses to 0 and `ok` would be trivially true.
    assert.ok(r.checked >= 3, `expected >=3 occurrences, checked ${r.checked}`);
  });

  it('THE REAL RUNBOOK still yields exactly one hydrate recipe line', () => {
    // The SKILL.md subjects are blanked, so the count is the runbook's alone: a split or
    // move that leaves the recipe behind reads 0, which `ok` would not notice.
    const r = checkDocumentedRecipes(ROOT, {
      readFile: (p) => (p.includes('SKILL.md') ? '' : fs.readFileSync(p, 'utf-8')),
    });
    assert.equal(r.checked, 1);
    assert.equal(r.ok, true, `drifted: ${JSON.stringify(r.mismatches)}`);
  });

  it('accepts the SAME recipe appearing many times — copies are not the defect', () => {
    const many = [
      'blah', PENDING_NOTE_READ_RECIPE, 'text', `> ${PENDING_NOTE_READ_RECIPE}`, 'more',
    ].join('\n');
    const r = checkDocumentedRecipes('/x', {
      readFile: (p) => (p.includes('SKILL.md') ? many : CONSUMER_HYDRATE_NPM_SCRIPT),
    });
    assert.equal(r.ok, true);
    assert.equal(r.checked, 3);
  });

  it('THE DIRECTION THAT MUST FIRE: one drifted copy fails, and is located', () => {
    const drifted = PENDING_NOTE_READ_RECIPE.replace('pending-note read', 'pending-note read --all');
    assert.notEqual(drifted, PENDING_NOTE_READ_RECIPE, 'the drifted copy must actually differ');
    const r = checkDocumentedRecipes('/x', {
      readFile: (p) => (p.includes('SKILL.md')
        ? `${PENDING_NOTE_READ_RECIPE}\n${drifted}`
        : CONSUMER_HYDRATE_NPM_SCRIPT),
    });
    assert.equal(r.ok, false);
    assert.equal(r.mismatches.length, 1);
    assert.equal(r.mismatches[0].line, 2, 'must name WHICH copy drifted');
  });

  it('strips only the blockquote marker, which is formatting rather than meaning', () => {
    const r = checkDocumentedRecipes('/x', {
      readFile: (p) => (p.includes('SKILL.md')
        ? `> ${PENDING_NOTE_READ_RECIPE}`
        : CONSUMER_HYDRATE_NPM_SCRIPT),
    });
    assert.equal(r.ok, true);
  });

  it('an unreadable doc FAILS, never passes on absence of evidence', () => {
    const r = checkDocumentedRecipes('/x', {
      readFile: () => { throw new Error('ENOENT'); },
    });
    assert.equal(r.ok, false);
    assert.equal(r.mismatches.length, 3, 'every subject doc reported');
  });
});

describe('the plain-clone remedy speaks the reader\u2019s package manager', () => {
  it('uses the injected install command verbatim', () => {
    // Audit R1 H3: the remedy was hardcoded to `npx` and aimed at a pnpm
    // consumer, where a corepack-managed image need not have npm on PATH.
    const p = planHydration({
      cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: false,
      installCommand: 'pnpm dlx github:Lbstrydom/claude-engineering-skills .',
    });
    assert.equal(p.code, 'no-tooling-here');
    assert.match(p.message, /pnpm dlx github:Lbstrydom\/claude-engineering-skills \./);
    assert.doesNotMatch(p.message, /npx /);
  });

  it('falls back to the npm dialect when nothing is injected', () => {
    const p = planHydration({
      cwd: MAIN, mainWorktree: MAIN, packageName: 'some-consumer', sourceExists: false,
    });
    assert.ok(p.message.includes(DEFAULT_INSTALL_COMMAND),
      `message must carry the default install command, got: ${p.message}`);
  });

  it('INSTALL_ARGV is what displayDlx is handed — one spelling, not two', () => {
    // A second literal here is how the rendered command and the documented one
    // drift apart.
    assert.equal(DEFAULT_INSTALL_COMMAND, `npx ${INSTALL_ARGV.join(' ')}`);
    assert.equal(displayDlx('pnpm', [...INSTALL_ARGV]), `pnpm dlx ${INSTALL_ARGV.join(' ')}`);
  });
});

describe('CONSUMER_HYDRATE_NPM_SCRIPT — one line that runs the tracked bootstrap', () => {
  // Prune, the stamp, link refusal and --dry-run are pinned against the bootstrap itself in
  // tests/hydrate-bootstrap.test.mjs. Here: the entry, the doctor's reading of it, and the
  // CES CLI that delegates to the same bootstrap.
  const tmpDirs = [];
  afterEach(() => {
    while (tmpDirs.length) {
      const dir = tmpDirs.pop();
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best-effort */ }
    }
  });
  const env = gitFixtureEnv();
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  const commit = (cwd) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'c');
  function consumer({ withTooling = true } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-entry-'));
    tmpDirs.push(root);
    const main = path.join(root, 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q');
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: {} }));
    git(main, 'add', 'package.json');
    commit(main);
    if (withTooling) {
      fs.mkdirSync(path.join(main, SYNCED_TOOLING_DIR, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(main, SYNCED_TOOLING_DIR, 'lib', 'b.mjs'), 'b');
      fs.writeFileSync(path.join(main, SYNCED_MANIFEST_PATH), JSON.stringify({ generatedAt: '2026-11-28T00:00:00Z', repo: 'o/r', branch: 'main', commitSha: 'c'.repeat(40), files: { 'scripts/.claude-skills/lib/b.mjs': `sha256:${'0'.repeat(64)}` } }));
    }
    return { root, main };
  }
  const canonical = JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`);

  it('is exactly "node <the tracked bootstrap destination>", and reads as current, stamping, not circular', () => {
    assert.equal(canonical['skills:hydrate'], `node ${LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST}`);
    assert.equal(hydrateRecipeVintage(canonical['skills:hydrate']), 'current');
    assert.equal(isCircularRemedy(canonical['skills:hydrate']), false);
  });

  it('the RETIRED inline one-liner reads as outdated (fails open, deletes through links); control: the current entry does not', () => {
    const r = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': RETIRED_ONE_LINER } }) });
    assert.equal(r.ok, false);
    assert.deepEqual(r.outdated, ['skills:hydrate']);
    assert.deepEqual(r.stampless, [], 'it stamps; its defect is a different one');
    const ok = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: canonical }), fileExists: () => true, headBlobState: () => 'same', headScripts: () => canonical });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const viaAlias = checkMarkerRemedies('/x', { readPackageJson: () => ({ scripts: { 'skills:hydrate': 'npm run real', real: RETIRED_ONE_LINER } }) });
    assert.deepEqual(viaAlias.outdated, ['skills:hydrate'], 'an npm-run alias is followed');
  });

  it('COMMIT STATE in a real repo: untracked and staged-only read as uncommitted; committed passes; an uncommitted entry change is caught', () => {
    const { main } = consumer({ withTooling: false });
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: canonical }));
    fs.mkdirSync(path.join(main, '.audit-loop'));
    fs.copyFileSync(BOOTSTRAP_SRC, path.join(main, HYDRATE_BOOTSTRAP_DEST));
    assert.deepEqual(checkMarkerRemedies(main).bootstrapUncommitted, ['skills:hydrate'], 'untracked');
    git(main, 'add', HYDRATE_BOOTSTRAP_DEST, 'package.json');
    assert.deepEqual(checkMarkerRemedies(main).bootstrapUncommitted, ['skills:hydrate'], 'staged only: a worktree from HEAD lacks it');
    commit(main);
    assert.equal(checkMarkerRemedies(main).ok, true, 'committed: what HEAD gives a worktree is the remedy on disk');
    // The bootstrap is committed, but the package.json entry change is not.
    git(main, 'rm', '-q', '--cached', 'package.json');
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: {} }));
    git(main, 'add', 'package.json');
    commit(main);
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: canonical }));
    assert.deepEqual(checkMarkerRemedies(main).bootstrapUncommitted, ['skills:hydrate'], 'HEAD\'s package.json lacks the entry');
  });

  it('RUN FOR REAL: the canonical entry, executed in a linked worktree, hydrates through the committed bootstrap', () => {
    const { root, main } = consumer();
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: canonical }));
    fs.mkdirSync(path.join(main, '.audit-loop'));
    fs.copyFileSync(BOOTSTRAP_SRC, path.join(main, HYDRATE_BOOTSTRAP_DEST));
    git(main, 'add', 'package.json', HYDRATE_BOOTSTRAP_DEST);
    commit(main);
    const wt = path.join(root, 'wt');
    git(main, 'worktree', 'add', '-q', '--detach', wt);
    const r = spawnSync(canonical['skills:hydrate'], { cwd: wt, env, shell: true, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(wt, SYNCED_TOOLING_DIR, 'lib', 'b.mjs')));
    assert.ok(fs.existsSync(path.join(wt, SYNCED_MANIFEST_PATH)));
    assert.match(r.stdout, /hydrated 2\/2 items/);
  });

  it('skills-hydrate.mjs DELEGATES the copy to the bootstrap of its own installation (--from names data only)', () => {
    const { root, main } = consumer();
    const wt = path.join(root, 'wt');
    git(main, 'worktree', 'add', '-q', '--detach', wt);
    // The source checkout has no .audit-loop/ at all: the bootstrap must come from this installation.
    assert.equal(fs.existsSync(path.join(main, '.audit-loop')), false);
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'skills-hydrate.mjs'), '--from', main], { cwd: wt, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /scripts\/\.claude-skills: 1 files - 1 added/);
    assert.ok(fs.existsSync(path.join(wt, SYNCED_MANIFEST_PATH)));
    // The same refusal surface: no stamp in the source is exit 1 from the planner, before any spawn.
    fs.rmSync(path.join(main, SYNCED_MANIFEST_PATH), { force: true, maxRetries: 3, retryDelay: 50, recursive: true });
    const no = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'skills-hydrate.mjs'), '--from', main], { cwd: wt, env, encoding: 'utf8' });
    assert.equal(no.status, 1);
    assert.match(no.stderr, /no bundle stamp/);
  });

  it('resolveBootstrapPath: consumer layout -> <root>/.audit-loop/, source layout -> the sibling file', () => {
    const consumerRoot = path.resolve('/c/repo');
    assert.equal(resolveBootstrapPath(path.join(consumerRoot, 'scripts', '.claude-skills')),
      path.join(consumerRoot, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST));
    assert.equal(resolveBootstrapPath(path.join(REPO_ROOT, 'scripts')), BOOTSTRAP_SRC);
    assert.ok(fs.existsSync(resolveBootstrapPath()), 'this installation has its bootstrap');
  });

  it('SHARED MESSAGES: the planner and the bootstrap say the same thing on the branches they share', () => {
    const run = (cwd) => spawnSync(process.execPath, [BOOTSTRAP_SRC], { cwd, env, encoding: 'utf8' });
    // main checkout
    const a = consumer();
    const mainOut = run(a.main);
    assert.equal(mainOut.stdout.trim(), planHydration({ cwd: a.main, mainWorktree: a.main, packageName: 'x', sourceExists: true, manifestExists: true }).message);
    // no tooling in main
    const b = consumer({ withTooling: false });
    const wtB = path.join(b.root, 'wt');
    git(b.main, 'worktree', 'add', '-q', '--detach', wtB);
    const mainB = fs.realpathSync(b.main);
    const expected = planHydration({ cwd: wtB, mainWorktree: resolveMainWorktree((c, args) => execFileSync(c, args, { cwd: wtB, encoding: 'utf8' })), packageName: 'x', sourceExists: false }).message;
    assert.equal(run(wtB).stderr.trim(), expected, `main=${mainB}`);
    // no stamp
    fs.mkdirSync(path.join(b.main, SYNCED_TOOLING_DIR), { recursive: true });
    fs.writeFileSync(path.join(b.main, SYNCED_TOOLING_DIR, 'a.mjs'), 'a');
    const expectedNoStamp = planHydration({ cwd: wtB, mainWorktree: resolveMainWorktree((c, args) => execFileSync(c, args, { cwd: wtB, encoding: 'utf8' })), packageName: 'x', sourceExists: true, manifestExists: false }).message;
    assert.equal(run(wtB).stderr.trim(), expectedNoStamp);
  });
});

describe('the doctor reads what a worktree made from HEAD receives (audit R1 H1/H4/H16)', () => {
  const env = gitFixtureEnv();
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  const commit = (cwd) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'c');
  const canonical = JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`);
  const roots = [];
  afterEach(() => { while (roots.length) { try { fs.rmSync(roots.pop(), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ } } });
  function committedConsumer(scripts) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-head-'));
    roots.push(root);
    git(root, 'init', '-q');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'c', scripts }));
    fs.mkdirSync(path.join(root, '.audit-loop'));
    fs.copyFileSync(BOOTSTRAP_SRC, path.join(root, HYDRATE_BOOTSTRAP_DEST));
    git(root, 'add', 'package.json', HYDRATE_BOOTSTRAP_DEST);
    commit(root);
    return root;
  }

  it('an edited-but-uncommitted bootstrap is uncommitted; control: committed reads ok', () => {
    const root = committedConsumer(canonical);
    assert.equal(checkMarkerRemedies(root).ok, true);
    fs.appendFileSync(path.join(root, HYDRATE_BOOTSTRAP_DEST), '// a newer sync\n');
    assert.deepEqual(checkMarkerRemedies(root).bootstrapUncommitted, ['skills:hydrate'], 'HEAD holds the older blob');
  });

  it('the SYNC does not report its own not-yet-committed bootstrap revision as "not committed"', () => {
    const root = committedConsumer(canonical);
    fs.appendFileSync(path.join(root, HYDRATE_BOOTSTRAP_DEST), '// a newer sync\n');
    assert.equal(circularHydrateEntry('c', root), null, 'HEAD carries a bootstrap and the entry');
  });

  it('the SYNC still reports a bootstrap or an entry that HEAD does not carry at all', () => {
    const noFile = committedConsumer(canonical);
    git(noFile, 'rm', '-q', '--cached', HYDRATE_BOOTSTRAP_DEST);
    commit(noFile);
    assert.deepEqual(circularHydrateEntry('c', noFile).bootstrapUncommitted, ['skills:hydrate']);

    const noEntry = committedConsumer({});
    fs.writeFileSync(path.join(noEntry, 'package.json'), JSON.stringify({ name: 'c', scripts: canonical }));
    assert.deepEqual(circularHydrateEntry('c', noEntry).bootstrapUncommitted, ['skills:hydrate']);
  });

  it('the alias chain is compared after resolution on both sides', () => {
    const root = committedConsumer({ 'skills:hydrate': 'npm run h', h: 'echo old' });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'c', scripts: { 'skills:hydrate': 'npm run h', h: canonical['skills:hydrate'] } }));
    assert.deepEqual(checkMarkerRemedies(root).bootstrapUncommitted, ['skills:hydrate'], 'HEAD\'s alias target is not the bootstrap');
  });

  it('HEAD with no package.json is uncommitted, not unknown; a repo with no HEAD is unknown, never ok-and-silent', () => {
    const root = committedConsumer({});
    git(root, 'rm', '-q', '--cached', 'package.json');
    commit(root);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'c', scripts: canonical }));
    assert.deepEqual(checkMarkerRemedies(root).bootstrapUncommitted, ['skills:hydrate']);

    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-nohead-'));
    roots.push(fresh);
    git(fresh, 'init', '-q');
    fs.writeFileSync(path.join(fresh, 'package.json'), JSON.stringify({ name: 'c', scripts: canonical }));
    fs.mkdirSync(path.join(fresh, '.audit-loop'));
    fs.copyFileSync(BOOTSTRAP_SRC, path.join(fresh, HYDRATE_BOOTSTRAP_DEST));
    const r = checkMarkerRemedies(fresh);
    assert.deepEqual(r.bootstrapCommitUnknown, ['skills:hydrate']);
    assert.deepEqual(r.bootstrapUncommitted, []);
  });
});

describe('runBootstrap — under --json the delegation failures still emit one object (audit R1 H6)', () => {
  const sink = () => { let t = ''; return { write: (s) => { t += s; }, text: () => t }; };
  it('a missing bootstrap, a spawn error and a signal each print one JSON failure and return 1', () => {
    for (const [bootstrap, spawn, code] of [
      [path.join(os.tmpdir(), 'no-such-bootstrap.mjs'), () => ({ status: 0 }), 'no-bootstrap'],
      [BOOTSTRAP_SRC, () => ({ error: new Error('EACCES') }), 'bootstrap-failed'],
      [BOOTSTRAP_SRC, () => ({ signal: 'SIGKILL', status: null }), 'bootstrap-failed'],
    ]) {
      const out = sink(), err = sink();
      assert.equal(runBootstrap({ bootstrap, base: '/b', cwd: '/c', asJson: true, spawn, out, err }), 1, code);
      const lines = out.text().trim().split('\n');
      assert.equal(lines.length, 1);
      assert.equal(JSON.parse(lines[0]).code, code);
      assert.ok(err.text().length > 0, 'diagnostics on stderr too');
    }
  });
  it('control: a child that ran is its own result — nothing is added, its status is returned', () => {
    const out = sink(), err = sink();
    assert.equal(runBootstrap({ bootstrap: BOOTSTRAP_SRC, base: '/b', cwd: '/c', asJson: true, spawn: () => ({ status: 1 }), out, err }), 1);
    assert.equal(out.text(), '');
  });
});

describe('stampNamesCommit — the planner reads a stamp the way the bootstrap refuses one (final-gate G1)', () => {
  it('absent, unparseable and sha-less are not a stamp; a hex sha is', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-stamp-'));
    try {
      const f = path.join(dir, 's.json');
      assert.equal(stampNamesCommit(f), false, 'absent');
      fs.writeFileSync(f, '{not json');
      assert.equal(stampNamesCommit(f), false, 'unparseable');
      fs.writeFileSync(f, JSON.stringify({ commitSha: null }));
      assert.equal(stampNamesCommit(f), false, 'no sha');
      fs.writeFileSync(f, JSON.stringify({ generatedAt: 't', repo: 'o/r', branch: 'main', commitSha: 'a'.repeat(40), files: { x: 'y' } }));
      assert.equal(stampNamesCommit(f), true, 'control');
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('END TO END: skills-hydrate in a main checkout with a malformed stamp exits 1, like the bootstrap', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-mainstamp-'));
    try {
      const env = gitFixtureEnv();
      execFileSync('git', ['init', '-q'], { cwd: root, env });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'some-consumer' }));
      fs.mkdirSync(path.join(root, SYNCED_TOOLING_DIR), { recursive: true });
      fs.writeFileSync(path.join(root, SYNCED_MANIFEST_PATH), '{not json');
      const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'skills-hydrate.mjs')], { cwd: root, env, encoding: 'utf8' });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, /no bundle stamp/);
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});
