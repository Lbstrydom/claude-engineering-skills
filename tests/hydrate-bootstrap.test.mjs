/**
 * @fileoverview `scripts/hydrate-bootstrap.mjs` — the tracked consumer `skills:hydrate`
 * bootstrap, run for real: a temp main checkout, a `git worktree add` worktree, the CLI
 * spawned in it. Plan: docs/plans/consumer-hydrate-bootstrap-hardening.md §9.
 *
 * **The negative controls run the RETIRED one-liner** (the canonical inline recipe until
 * this file replaced it, kept in tests/fixtures/hydrate/retired-inline-recipe.json) on the
 * same fixture. Each one shows the instrument sees the defect the new contract removes:
 * it exits 0 with no stamp, and it deletes through a junction. A test whose control
 * cannot fail proves nothing.
 *
 * Tier 3 (testing-doctrine.md): the consumer sync / relocation seam. No network, no spend.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { gitFixtureEnv } from './helpers/fixtures.mjs';
import { LAYOUT_CONSTANTS, sourceRelToDestRel } from '../scripts/lib/sync-path-map.mjs';
import { SyncManifestSchema, buildConsumerManifest, MANIFEST_RELATIVE_PATH } from '../scripts/lib/sync-manifest.mjs';
import { rewriteCommandSurface } from '../scripts/lib/sync-rewriter.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BOOTSTRAP = path.join(ROOT, 'scripts', 'hydrate-bootstrap.mjs');
const RETIRED = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/hydrate/retired-inline-recipe.json'), 'utf8'));
const SHA = 'a'.repeat(40);
const GOOD_STAMP = JSON.stringify({ generatedAt: '2026-11-28T00:00:00Z', repo: 'o/r', branch: 'main', commitSha: SHA, files: { 'scripts/.claude-skills/a.mjs': `sha256:${'0'.repeat(64)}` } });

const tmpRoots = [];
after(() => {
  for (const d of tmpRoots) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
  }
});

/** A main checkout with one commit, a linked worktree, and the given tooling + stamp in main. */
function fixture({ tooling = { 'a.mjs': 'a', 'lib/b.mjs': 'b' }, stamp = GOOD_STAMP, scriptsInWorktree = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-boot-'));
  tmpRoots.push(root);
  const main = path.join(root, 'main');
  const wt = path.join(root, 'wt');
  const env = gitFixtureEnv();
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(main);
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
  if (scriptsInWorktree) {
    fs.mkdirSync(path.join(main, 'scripts'));
    fs.writeFileSync(path.join(main, 'scripts', 'own.js'), 'consumer-owned\n');
  }
  git(main, 'add', '.');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  git(main, 'worktree', 'add', '-q', '--detach', wt);
  const toolingDir = path.join(main, 'scripts', '.claude-skills');
  for (const [rel, body] of Object.entries(tooling)) {
    fs.mkdirSync(path.dirname(path.join(toolingDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(toolingDir, rel), body);
  }
  if (stamp !== null) {
    fs.mkdirSync(path.join(main, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(main, 'scripts', '.sync-manifest.json'), stamp);
  }
  return { root, main, wt, env, toolingDir, mirror: path.join(wt, 'scripts', '.claude-skills') };
}

const run = (fx, args = [], extraEnv = {}) => spawnSync(process.execPath, [BOOTSTRAP, ...args],
  { cwd: fx.wt, env: { ...fx.env, ...extraEnv }, encoding: 'utf8' });
const runRetired = (fx) => spawnSync(process.execPath, ['-e', RETIRED.body.match(/^node -e "([\s\S]*)"$/)[1]],
  { cwd: fx.wt, env: fx.env, encoding: 'utf8' });
const link = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
const exists = (...p) => fs.existsSync(path.join(...p));

describe('hydrate-bootstrap — the file itself', () => {
  const src = fs.readFileSync(BOOTSTRAP, 'utf8');

  it('imports node: builtins only and exports nothing (it runs where nothing else exists)', () => {
    const specifiers = [...src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.ok(specifiers.length > 0, 'the scan found no imports at all: the regex is broken');
    assert.deepEqual(specifiers.filter((s) => !s.startsWith('node:')), []);
    assert.equal(/^\s*export\s/m.test(src), false, 'an export would make it importable, and then it needs an entry guard');
    assert.equal(/\bprocess\.exit\(/.test(src), false, 'process.exit truncates a piped stdout; set process.exitCode');
  });

  it('its layout literals agree with sync-path-map (N copies legal, drift not)', () => {
    const lit = (name) => src.match(new RegExp(`const ${name} = '([^']+)'`))?.[1];
    assert.equal(lit('TOOLING_DIR'), LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR);
    assert.equal(lit('STAMP_PATH'), LAYOUT_CONSTANTS.MANIFEST_PATH);
    assert.equal(lit('STAMP_PATH'), MANIFEST_RELATIVE_PATH);
    assert.equal(lit('SYNC_JOURNAL_PATH'), LAYOUT_CONSTANTS.IN_PROGRESS_JOURNAL);
    assert.equal(`${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${lit('SYNC_LOCK_NAME')}`, LAYOUT_CONSTANTS.SYNC_LOCK);
  });

  it('ships to the tracked .audit-loop/ destination, and the sync rewriter leaves its bytes alone', () => {
    assert.equal(sourceRelToDestRel('scripts/hydrate-bootstrap.mjs'), '.audit-loop/hydrate-bootstrap.mjs');
    const owned = new Set(['hydrate-bootstrap.mjs', 'skills-hydrate.mjs', 'cross-skill.mjs']);
    const out = rewriteCommandSurface({ relPath: 'scripts/hydrate-bootstrap.mjs', content: src, config: { ownedSourceTails: owned } });
    assert.equal(out.changed, false);
    assert.equal(out.rewritten, src);
  });

  it('--selfcheck-relocation prints OK from a relocated copy (the .audit-loop/ destination)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-reloc-'));
    tmpRoots.push(dir);
    fs.mkdirSync(path.join(dir, '.audit-loop'));
    const copy = path.join(dir, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST);
    fs.copyFileSync(BOOTSTRAP, copy);
    const r = spawnSync(process.execPath, [copy, '--selfcheck-relocation'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'OK');
  });

  it('--help is a pure read: prints usage, exit 0', () => {
    const r = spawnSync(process.execPath, [BOOTSTRAP, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /--dry-run/);
  });

  it('an unknown flag or a valueless --from is a usage error (exit 2)', () => {
    for (const args of [['--bogus'], ['--from'], ['--from='], ['--from', '--json']]) {
      const r = spawnSync(process.execPath, [BOOTSTRAP, ...args], { encoding: 'utf8' });
      assert.equal(r.status, 2, args.join(' '));
    }
  });
});

describe('hydrate-bootstrap — the contract, each with its negative control', () => {
  it('NO SOURCE: exits 1 and creates nothing; control: with a source it hydrates', () => {
    const fx = fixture({ tooling: {} });
    fs.rmSync(fx.toolingDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const r = run(fx);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /no tooling at .* re-sync the main checkout first/);
    assert.equal(fs.existsSync(fx.mirror), false);

    const ok = run(fixture());
    assert.equal(ok.status, 0, ok.stderr);
  });

  it('LINK TARGET: a junction at scripts/.claude-skills is refused and nothing outside is touched; control: unlinked, the same tree hydrates', () => {
    const fx = fixture();
    const outside = path.join(fx.root, 'precious');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'node_modules-sentinel.txt'), 'do not delete');
    link(outside, fx.mirror);

    const r = run(fx);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /symlink\/junction/);
    assert.deepEqual(fs.readdirSync(outside), ['node_modules-sentinel.txt'], 'nothing written into, or deleted from, the link target');

    fs.rmSync(fx.mirror, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.deepEqual(fs.readdirSync(outside), ['node_modules-sentinel.txt'], 'removing the link left its target alone');
    assert.equal(run(fx).status, 0, 'the refusal is about the link, not the tree');
  });

  it('LINK ANCESTOR (the data-loss shape): a junctioned scripts/ is refused; control: the retired one-liner deletes through it', () => {
    // Intermediate path components are always followed, so a worktree whose scripts/ is a
    // junction makes every write and every prune land in the junction's target.
    const mk = () => {
      const fx = fixture({ scriptsInWorktree: false });
      const outside = path.join(fx.root, 'other-tree-scripts');
      fs.mkdirSync(path.join(outside, '.claude-skills'), { recursive: true });
      fs.writeFileSync(path.join(outside, '.claude-skills', 'someone-elses.mjs'), 'theirs');
      link(outside, path.join(fx.wt, 'scripts'));
      return { fx, outside };
    };
    const { fx, outside } = mk();
    const r = run(fx);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /symlink\/junction/);
    assert.deepEqual(fs.readdirSync(path.join(outside, '.claude-skills')), ['someone-elses.mjs']);

    const c = mk();
    const old = runRetired(c.fx);
    assert.equal(old.status, 0, old.stderr);
    assert.equal(fs.existsSync(path.join(c.outside, '.claude-skills', 'someone-elses.mjs')), false,
      'the control must show the defect: the retired recipe pruned a file in another tree');
    assert.ok(fs.existsSync(path.join(c.outside, '.claude-skills', 'a.mjs')), 'and wrote the tooling into it');
  });

  it('LINK INSIDE: a junction nested in the mirror is refused; control: a real directory hydrates', () => {
    const fx = fixture();
    const outside = path.join(fx.root, 'elsewhere');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'k');
    fs.mkdirSync(fx.mirror, { recursive: true });
    link(outside, path.join(fx.mirror, 'lib'));
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /lib -> /);
    assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);

    fs.rmSync(path.join(fx.mirror, 'lib'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(run(fx).status, 0, 'with the link gone the same tree hydrates');
  });

  it('A LINKED SOURCE is refused too (the sync never writes one)', () => {
    const fx = fixture();
    const real = path.join(fx.root, 'real-tooling');
    fs.renameSync(fx.toolingDir, real);
    link(real, fx.toolingDir);
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /symlink\/junction/);
    assert.equal(fs.existsSync(fx.mirror), false);
  });

  it('MISSING STAMP: exits non-zero; control: the retired one-liner exits 0', () => {
    const fx = fixture({ stamp: null });
    const r = run(fx);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no bundle stamp/);
    assert.equal(fs.existsSync(fx.mirror), false, 'refused before the first write');
    const old = runRetired(fx);
    assert.equal(old.status, 0, 'the control must show the defect: the old recipe fails open');
    assert.match(old.stdout, /no bundle stamp/);
  });

  it('MALFORMED STAMP: unparseable, no commitSha, no files map each exit non-zero; control: a valid stamp hydrates and prints its sha', () => {
    // Each case changes ONE field of a schema-valid stamp, so it proves that field's check (audit R6 M2).
    const good = JSON.parse(GOOD_STAMP);
    const without = (k) => { const c = { ...good }; delete c[k]; return JSON.stringify(c); };
    for (const stamp of ['{not json', '[]', without('commitSha'), JSON.stringify({ ...good, commitSha: 'nothex!' }),
      JSON.stringify({ ...good, commitSha: null }), without('files'), JSON.stringify({ ...good, files: {} }),
      without('repo'), JSON.stringify({ ...good, files: { 'scripts/.claude-skills/a.mjs': 'sha256:x' } })]) {
      const fx = fixture({ stamp });
      const r = run(fx);
      assert.notEqual(r.status, 0, stamp);
      assert.match(r.stderr, /bundle stamp/, stamp);
      assert.equal(exists(fx.wt, 'scripts', '.sync-manifest.json'), false, stamp);
    }
    const fx = fixture();
    const ok = run(fx);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, new RegExp(`bundle ${SHA.slice(0, 12)}`));
    assert.equal(fs.readFileSync(path.join(fx.wt, 'scripts', '.sync-manifest.json'), 'utf8'), GOOD_STAMP);
  });

  it('STAMP PARITY: a manifest the sync writes passes; a null-sha one (git-less source) is refused by design', () => {
    const files = { 'scripts/.claude-skills/a.mjs': `sha256:${'a'.repeat(64)}` };
    const real = buildConsumerManifest({ generatedAt: '2026-11-28T00:00:00Z', repo: 'o/r', sourceGitMeta: { branch: 'main', commitSha: SHA }, files });
    SyncManifestSchema.parse(real);
    assert.equal(run(fixture({ stamp: JSON.stringify(real) })).status, 0);
    // Both directions: what the schema rejects, the bootstrap rejects too.
    for (const broken of [{ ...real, repo: '' }, { ...real, files: { 'scripts/.claude-skills/a.mjs': 'sha256:short' } }, { ...real, layout: 'other' }]) {
      assert.equal(SyncManifestSchema.safeParse(broken).success, false, 'fixture invalid: the schema must reject it');
      assert.equal(run(fixture({ stamp: JSON.stringify(broken) })).status, 1, JSON.stringify(broken).slice(0, 80));
    }
    const noSha = buildConsumerManifest({ generatedAt: '2026-11-28T00:00:00Z', repo: 'o/r', sourceGitMeta: null, files });
    SyncManifestSchema.parse(noSha);
    assert.equal(run(fixture({ stamp: JSON.stringify(noSha) })).status, 1);
  });

  it('PRUNE: a file the source dropped is removed, named and counted; control: a file the source still has is kept', () => {
    const fx = fixture();
    assert.equal(run(fx).status, 0);
    fs.rmSync(path.join(fx.toolingDir, 'lib'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(exists(fx.mirror, 'lib'), false);
    assert.ok(exists(fx.mirror, 'a.mjs'));
    assert.match(r.stdout, /1 files - 0 added, 0 updated, 1 unchanged, 1 pruned/);
    assert.match(r.stdout, /pruned: scripts\/\.claude-skills\/lib/);
  });

  it('DRY RUN: deletes and writes nothing but names what would go; control: the same run without the flag deletes it', () => {
    const fx = fixture();
    assert.equal(run(fx).status, 0);
    fs.writeFileSync(path.join(fx.mirror, 'stale.mjs'), 'stale');
    fs.writeFileSync(path.join(fx.toolingDir, 'new.mjs'), 'new');
    const stampBefore = fs.readFileSync(path.join(fx.wt, 'scripts', '.sync-manifest.json'), 'utf8');

    const dry = run(fx, ['--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /would prune: scripts\/\.claude-skills\/stale\.mjs/);
    assert.match(dry.stdout, /1 to add/);
    assert.ok(exists(fx.mirror, 'stale.mjs'), 'dry run deleted nothing');
    assert.equal(exists(fx.mirror, 'new.mjs'), false, 'dry run wrote nothing');
    assert.equal(exists(fx.wt, 'scripts', '.hydrate.lock'), false, 'dry run took no lock');
    assert.equal(fs.readFileSync(path.join(fx.wt, 'scripts', '.sync-manifest.json'), 'utf8'), stampBefore);

    assert.equal(run(fx).status, 0);
    assert.equal(exists(fx.mirror, 'stale.mjs'), false);
    assert.ok(exists(fx.mirror, 'new.mjs'));
  });

  it('COUNTS by name: added, updated, unchanged; --json carries the same', () => {
    const fx = fixture({ tooling: { 'a.mjs': 'a', 'b.mjs': 'b', 'c.mjs': 'c' } });
    assert.match(run(fx).stdout, /3 files - 3 added, 0 updated, 0 unchanged, 0 pruned/);
    fs.writeFileSync(path.join(fx.toolingDir, 'b.mjs'), 'b2');
    const j = JSON.parse(run(fx, ['--json']).stdout);
    assert.equal(j.ok, true);
    assert.equal(j.stamp.commitSha, SHA);
    assert.deepEqual(j.items[0].updated, ['b.mjs']);
    assert.equal(j.items[0].unchanged, 2);
    assert.equal(j.items[1].copied, true);
  });

  it('TYPE TRANSITIONS: a source dir replacing a dest file and the reverse, nested too', () => {
    const fx = fixture({ tooling: { 'x': 'file', 'd/inner.mjs': 'i', 'n/deep': 'file' } });
    assert.equal(run(fx).status, 0);
    fs.rmSync(path.join(fx.toolingDir, 'x'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.mkdirSync(path.join(fx.toolingDir, 'x'));
    fs.writeFileSync(path.join(fx.toolingDir, 'x', 'now-a-dir.mjs'), '1');
    fs.rmSync(path.join(fx.toolingDir, 'd'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.writeFileSync(path.join(fx.toolingDir, 'd'), 'now a file');
    fs.rmSync(path.join(fx.toolingDir, 'n', 'deep'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.mkdirSync(path.join(fx.toolingDir, 'n', 'deep'));
    fs.writeFileSync(path.join(fx.toolingDir, 'n', 'deep', 'z.mjs'), 'z');
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(exists(fx.mirror, 'x', 'now-a-dir.mjs'));
    assert.equal(fs.readFileSync(path.join(fx.mirror, 'd'), 'utf8'), 'now a file');
    assert.ok(exists(fx.mirror, 'n', 'deep', 'z.mjs'));
  });

  it('FRESH WORKTREE: no scripts/ at all is created, hydrated and stamped', () => {
    const fx = fixture({ scriptsInWorktree: false });
    assert.equal(exists(fx.wt, 'scripts'), false);
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(exists(fx.mirror, 'lib', 'b.mjs'));
    assert.ok(exists(fx.wt, 'scripts', '.sync-manifest.json'));
  });

  it('MAIN CHECKOUT: a no-op that says so, compared by real path; but its stamp must still be valid', () => {
    const fx = fixture();
    const r = spawnSync(process.execPath, [BOOTSTRAP], { cwd: fx.main, env: fx.env, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /main checkout - nothing to do/);
    for (const stamp of [null, '{not json']) {
      const bad = fixture({ stamp });
      const b = spawnSync(process.execPath, [BOOTSTRAP], { cwd: bad.main, env: bad.env, encoding: 'utf8' });
      assert.equal(b.status, 1, String(stamp));
      assert.match(b.stderr, /bundle stamp/);
    }
  });

  it('CONCURRENCY: a held hydrate lock and a source mid-sync each refuse; control: lock absent hydrates', () => {
    const fx = fixture();
    fs.mkdirSync(path.join(fx.wt, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fx.wt, 'scripts', '.hydrate.lock'), '1');
    const busy = run(fx);
    assert.equal(busy.status, 1);
    assert.match(busy.stderr, /another hydration holds/);
    assert.equal(fs.existsSync(fx.mirror), false);
    fs.rmSync(path.join(fx.wt, 'scripts', '.hydrate.lock'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

    fs.writeFileSync(path.join(fx.toolingDir, '.sync.lock'), '1');
    const syncing = run(fx);
    assert.equal(syncing.status, 1);
    assert.match(syncing.stderr, /a sync is writing/);
    fs.rmSync(path.join(fx.toolingDir, '.sync.lock'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.writeFileSync(path.join(fx.main, 'scripts', '.sync-in-progress.json'), '{}');
    assert.equal(run(fx).status, 1);
    fs.rmSync(path.join(fx.main, 'scripts', '.sync-in-progress.json'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

    assert.equal(run(fx).status, 0);
    assert.equal(exists(fx.wt, 'scripts', '.hydrate.lock'), false, 'the lock is released');
    assert.equal(exists(fx.mirror, '.sync.lock'), false, 'the sync lock is never copied');
  });

  it('SOURCE CHANGES MID-RUN: the stamp is not published; control: an unchanged source publishes it', async () => {
    const fx = fixture();
    const release = path.join(fx.root, 'release');
    const child = spawn(process.execPath, [BOOTSTRAP], { cwd: fx.wt, env: { ...fx.env, HYDRATE_BOOTSTRAP_TEST_PAUSE: release } });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const done = new Promise((resolve) => child.on('close', resolve));
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(`${release}.ready`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fs.existsSync(`${release}.ready`), 'the child reached the pause point');
    fs.writeFileSync(path.join(fx.main, 'scripts', '.sync-manifest.json'), JSON.stringify({ commitSha: 'b'.repeat(40), files: { a: 'x' } }));
    fs.writeFileSync(release, '');
    assert.equal(await done, 1, stderr);
    assert.match(stderr, /source changed while hydrating/);
    assert.equal(exists(fx.wt, 'scripts', '.sync-manifest.json'), false, 'no stamp over a tree it may not describe');

    const fx2 = fixture();
    const release2 = path.join(fx2.root, 'release');
    fs.writeFileSync(release2, '');
    assert.equal(run(fx2, [], { HYDRATE_BOOTSTRAP_TEST_PAUSE: release2 }).status, 0);
    assert.ok(exists(fx2.wt, 'scripts', '.sync-manifest.json'));
  });

  it('A SYNC STARTING MID-RUN (its lock appears, stamp unchanged): the stamp is not published', async () => {
    const fx = fixture();
    const r = await pausedRun(fx, [], () => fs.writeFileSync(path.join(fx.toolingDir, '.sync.lock'), '1'));
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /source changed while hydrating/);
    assert.equal(exists(fx.wt, 'scripts', '.sync-manifest.json'), false);
  });

  it('EXECUTION FAILURE: exit 1, io-error with phase and path, exactly one JSON object, no stamp', async () => {
    const fx = fixture();
    // The worktree's scripts/ vanishes mid-run, so the stamp write cannot land.
    const r = await pausedRun(fx, ['--json'], () => fs.rmSync(path.join(fx.wt, 'scripts'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
    assert.equal(r.status, 1, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 1, 'exactly one JSON object on stdout');
    const j = JSON.parse(lines[0]);
    assert.equal(j.ok, false);
    assert.equal(j.code, 'io-error');
    assert.equal(j.phase, 'write-stamp');
    assert.ok(j.path, JSON.stringify(j));
    assert.equal(exists(fx.wt, 'scripts', '.sync-manifest.json'), false);
  });

  it('HARD LINK: an updated destination file hard-linked outside is replaced, the outside file untouched', () => {
    const fx = fixture();
    assert.equal(run(fx).status, 0);
    const outside = path.join(fx.root, 'outside-sentinel.mjs');
    fs.writeFileSync(outside, 'theirs');
    fs.rmSync(path.join(fx.mirror, 'a.mjs'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.linkSync(outside, path.join(fx.mirror, 'a.mjs'));
    assert.equal(fs.statSync(outside).nlink, 2, 'fixture invalid: not hard-linked');
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(fx.mirror, 'a.mjs'), 'utf8'), 'a');
    assert.equal(fs.readFileSync(outside, 'utf8'), 'theirs', 'writing through the hard link would have overwritten this');
  });

  it('CONTAINMENT IS BY COMPONENT: a directory named ..cache is inside the tree', () => {
    const fx = fixture({ tooling: { '..cache/x.mjs': 'x', 'a.mjs': 'a' } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(exists(fx.mirror, '..cache', 'x.mjs'));
  });

  it('SPECIAL FILES (a FIFO) in the source are refused, never read', { skip: process.platform === 'win32' }, () => {
    const fx = fixture();
    execFileSync('mkfifo', [path.join(fx.toolingDir, 'pipe')]);
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /neither a file nor a directory/);
  });

  it('DESTINATION BUSY: a sync lock or journal in the worktree is refused, never pruned', () => {
    const fx = fixture();
    fs.mkdirSync(fx.mirror, { recursive: true });
    fs.writeFileSync(path.join(fx.mirror, '.sync.lock'), '1');
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a sync is writing/);
    assert.ok(exists(fx.mirror, '.sync.lock'), 'the lock is control state, not a stale file');
    fs.rmSync(path.join(fx.mirror, '.sync.lock'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(run(fx).status, 0, 'control: without it the tree hydrates');
  });

  it('SEPARATE GIT DIR: git cannot name the main checkout, so it refuses with the --from hint; control: --from hydrates', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-sepgit-'));
    tmpRoots.push(root);
    const env = gitFixtureEnv();
    const main = path.join(root, 'main');
    const gitDir = path.join(root, 'elsewhere.git');
    const wt = path.join(root, 'wt');
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.mkdirSync(main);
    git(main, 'init', '-q', '--separate-git-dir', gitDir);
    fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
    git(main, 'add', '.');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    git(main, 'worktree', 'add', '-q', '--detach', wt);
    fs.mkdirSync(path.join(main, 'scripts', '.claude-skills'), { recursive: true });
    fs.writeFileSync(path.join(main, 'scripts', '.claude-skills', 'a.mjs'), 'a');
    fs.writeFileSync(path.join(main, 'scripts', '.sync-manifest.json'), GOOD_STAMP);
    const r = spawnSync(process.execPath, [BOOTSTRAP], { cwd: wt, env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /could not resolve the main worktree .*--from/);
    assert.equal(fs.existsSync(path.join(wt, 'scripts', '.claude-skills')), false, 'nothing guessed, nothing written');
    const ok = spawnSync(process.execPath, [BOOTSTRAP, '--from', main], { cwd: wt, env, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(fs.existsSync(path.join(wt, 'scripts', '.claude-skills', 'a.mjs')));
  });
});

/** Run the bootstrap paused after its copy, apply `during`, release it, and collect the result. */
async function pausedRun(fx, args, during) {
  const release = path.join(fx.root, `release-${Date.now()}`);
  const child = spawn(process.execPath, [BOOTSTRAP, ...args], { cwd: fx.wt, env: { ...fx.env, HYDRATE_BOOTSTRAP_TEST_PAUSE: release } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve) => child.on('close', resolve));
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(`${release}.ready`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fs.existsSync(`${release}.ready`), 'the child reached the pause point');
  during();
  fs.writeFileSync(release, '');
  const status = await done;
  return { status, stdout, stderr };
}

describe('hydrate-bootstrap — permission bits', () => {
  // Windows has no executable bit, so there is nothing to keep or lose there.
  const posix = process.platform !== 'win32';

  it('keeps a source file\'s executable bit in the worktree copy', { skip: !posix && 'no executable bit on Windows' }, () => {
    const fx = fixture({ tooling: { 'hook.sh': '#!/bin/sh\necho ok\n', 'plain.mjs': 'x' } });
    fs.chmodSync(path.join(fx.toolingDir, 'hook.sh'), 0o755);
    fs.chmodSync(path.join(fx.toolingDir, 'plain.mjs'), 0o644);
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.statSync(path.join(fx.mirror, 'hook.sh')).mode & 0o777, 0o755, 'executable bit kept');
    assert.equal(fs.statSync(path.join(fx.mirror, 'plain.mjs')).mode & 0o777, 0o644, 'a non-executable file stays non-executable');
  });

  it('negative control: the default create mode (what writeNew did before) drops the executable bit', { skip: !posix && 'no executable bit on Windows' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrate-mode-'));
    tmpRoots.push(dir);
    const p = path.join(dir, 'hook.sh');
    fs.writeFileSync(p, '#!/bin/sh\n', { flag: 'wx' });
    assert.equal(fs.statSync(p).mode & 0o111, 0, 'a plain create is not executable, so the test above would fail without the chmod');
  });
});

describe('hydrate-bootstrap — permission bits are part of "unchanged"', () => {
  const posix = process.platform !== 'win32';
  it('repairs an earlier copy that lost its executable bit (same bytes, different mode)', { skip: !posix && 'no executable bit on Windows' }, () => {
    const fx = fixture({ tooling: { 'hook.sh': '#!/bin/sh\necho ok\n' } });
    fs.chmodSync(path.join(fx.toolingDir, 'hook.sh'), 0o755);
    assert.equal(run(fx).status, 0);
    fs.chmodSync(path.join(fx.mirror, 'hook.sh'), 0o644); // what the old bootstrap left behind
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.statSync(path.join(fx.mirror, 'hook.sh')).mode & 0o777, 0o755, 'mode repaired');
    assert.match(r.stdout, /1 updated/, 'counted as an update, not unchanged');
  });
});
