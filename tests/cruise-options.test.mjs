/**
 * @fileoverview The import-graph cruise must not PARSE files the repo does not
 * own (upstream a8b53b6b: 945 MB of gitignored session bundles under `scripts/`
 * ran extract out of heap at 4 GB and at 8 GB). Ownership used to be applied to
 * edges only after dependency-cruiser had already read every file.
 *
 * The end-to-end cases drive the real extract.mjs; the observable for "parsed"
 * is the `disowned` edge bucket, which only a parsed file can feed.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { disownedPattern, buildCruiseOptions } from '../scripts/lib/symbol-index/cruise-options.mjs';

const EXTRACT = fileURLToPath(new URL('../scripts/symbol-index/extract.mjs', import.meta.url));
const made = [];

function tmpRepo(files, { git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruise-options-'));
  made.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  if (git) execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function extract(repo) {
  const res = spawnSync(process.execPath, [EXTRACT, '--root', repo], { cwd: repo, encoding: 'utf-8' });
  assert.equal(res.status, 0, res.stderr);
  const rows = res.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return {
    imports: rows.filter((r) => r.type === 'import').map((r) => `${r.importer}>${r.imported}`),
    coverage: rows.find((r) => r.type === 'coverage')?.extraction,
    stderr: res.stderr,
  };
}

const FILES = {
  '.gitignore': 'scripts/sessions/\n',
  'scripts/a.mjs': "import './b.mjs';\nexport const a = 1;\n",
  'scripts/b.mjs': 'export const b = 1;\n',
  'scripts/sessions/one/bundle.mjs': "import '../../b.mjs';\n",
};

describe('extract: the cruise never reads a disowned tree', () => {
  it('an ignored-and-untracked file is not parsed (no disowned edge to drop)', () => {
    const { imports, coverage } = extract(tmpRepo(FILES));
    assert.deepEqual(imports, ['scripts/a.mjs>scripts/b.mjs']);
    assert.equal(coverage.edges.disowned, 0, 'a non-zero bucket means the ignored file was read');
  });

  it('a checkout whose ownership cannot be asked is not cruised at all', () => {
    const repo = tmpRepo(FILES, { git: false });
    fs.mkdirSync(path.join(repo, '.git')); // looks like a checkout, git cannot answer
    const { imports, coverage, stderr } = extract(repo);
    assert.deepEqual(imports, []);
    assert.equal(coverage.outcome, 'failed');
    assert.match(stderr, /ownership/);
  });

  it('a root NESTED inside a checkout counts as a checkout', async () => {
    const repo = tmpRepo({ 'pkg/scripts/a.mjs': 'export const a = 1;\n' });
    await assert.rejects(
      buildCruiseOptions({ repoRoot: path.join(repo, 'pkg'), ownershipDegraded: true }),
      /ownership/,
    );
  });

  it('a dangling .git link still marks a checkout', async () => {
    const repo = tmpRepo({ 'scripts/a.mjs': 'export const a = 1;\n' }, { git: false });
    fs.symlinkSync(path.join(repo, 'gone'), path.join(repo, '.git'), 'junction');
    await assert.rejects(buildCruiseOptions({ repoRoot: repo, ownershipDegraded: true }), /ownership/);
  });

  it('a tracked file that matches an ignore pattern stays in the graph; its untracked neighbour does not', () => {
    const repo = tmpRepo({ ...FILES, 'scripts/sessions/kept.mjs': "import '../b.mjs';\n" });
    execFileSync('git', ['add', '-f', 'scripts/sessions/kept.mjs'], { cwd: repo });
    const { imports, coverage } = extract(repo);
    assert.ok(imports.includes('scripts/sessions/kept.mjs>scripts/b.mjs'), imports.join());
    assert.equal(coverage.edges.disowned, 0);
  });

  it('a tree that is not a checkout is cruised as before', () => {
    const { imports, coverage } = extract(tmpRepo(FILES, { git: false }));
    assert.equal(coverage.outcome, 'ok');
    assert.ok(imports.includes('scripts/a.mjs>scripts/b.mjs'));
  });
});

describe('disownedPattern', () => {
  const root = path.resolve('repo');
  const owned = (...rels) => rels.map((r) => path.join(root, r));
  const build = (disowned, ownedFiles, cwd = root) =>
    disownedPattern({ disowned: new Set(disowned), ownedFiles, repoRoot: root, cwd });

  it('collapses a wholly disowned tree to its highest directory', () => {
    const p = build(['scripts/s/1/a.js', 'scripts/s/2/b.js'], owned('scripts/x.mjs'));
    assert.equal(p, '^(?:scripts/s)(?:/|$)');
    assert.ok(new RegExp(p).test('scripts/s/2/b.js'));
    assert.ok(!new RegExp(p).test('scripts/sync.mjs'), 'a sibling sharing a prefix stays');
  });

  it('keeps an owned neighbour: a disowned file in an owned directory is listed alone', () => {
    const re = new RegExp(build(['lib/gen.js'], owned('lib/real.js')));
    assert.ok(re.test('lib/gen.js'));
    assert.ok(!re.test('lib/real.js'));
    assert.ok(!re.test('lib/genXjs'), 'the dot is escaped');
  });

  it('is relative to the cwd dependency-cruiser reports in', () => {
    const p = build(['vendor/a.js'], owned('src/a.js'), path.join(root, 'sub'));
    assert.ok(new RegExp(p).test('../vendor/a.js'));
  });

  it('refuses a cwd inside a disowned tree, where no relative pattern can cover it', () => {
    assert.throws(() => build(['sessions/a.js'], owned('src/a.js'), path.join(root, 'sessions')), /disowned/);
    assert.throws(() => build(['sessions/a.js'], owned('src/a.js'), path.join(root, 'sessions', 'deep')), /disowned/);
  });

  it('is null when there is nothing to exclude or ownership was not asked', () => {
    assert.equal(build([], owned('a.js')), null);
    assert.equal(disownedPattern({ disowned: null, ownedFiles: [], repoRoot: root }), null);
  });

  it('cruises a populated tree of interleaved owned and disowned directories', async (t) => {
    const files = {};
    for (let i = 0; i < 300; i++) {
      files[`scripts/d${i}/gen.mjs`] = 'export const g = 1;\n';
      files[`scripts/m${i}/gen.mjs`] = 'export const g = 1;\n';
      files[`scripts/m${i}/own.mjs`] = 'export const o = 1;\n';
    }
    const repo = tmpRepo(files);
    const rels = Object.keys(files);
    const started = Date.now();
    const options = await buildCruiseOptions({
      repoRoot: repo, disowned: new Set(rels.filter((r) => r.endsWith('gen.mjs'))),
      ownedFiles: rels.filter((r) => r.endsWith('own.mjs')).map((r) => path.join(repo, r)), cwd: process.cwd(),
    });
    const { cruise } = await import('dependency-cruiser');
    const result = await cruise([path.join(repo, 'scripts')], options);
    assert.equal(result.output.modules.length, 300);
    assert.ok(result.output.modules.every((m) => m.source.endsWith('own.mjs')));
    t.diagnostic(`900 files cruised-or-excluded in ${Date.now() - started}ms, heap ${Math.round(process.memoryUsage().heapUsed / 1e6)}MB`);
  });

  it('builds a 20,000-path pattern the real cruise accepts', async () => {
    const disowned = [];
    const mine = [];
    for (let i = 0; i < 10_000; i++) {
      disowned.push(`scripts/d${i}/gen.js`, `scripts/m${i}/gen.js`);
      mine.push(`scripts/m${i}/own.js`);
    }
    const repo = tmpRepo({ 'scripts/a.mjs': 'export const a = 1;\n', 'scripts/d0/gen.js': 'x\n' });
    const options = await buildCruiseOptions({
      repoRoot: repo, disowned: new Set(disowned), ownedFiles: mine.map((r) => path.join(repo, r)),
      cwd: process.cwd(),
    });
    const { cruise } = await import('dependency-cruiser');
    const result = await cruise([path.join(repo, 'scripts')], options);
    assert.deepEqual(result.output.modules.map((m) => path.basename(m.source)), ['a.mjs']);
  });
});
