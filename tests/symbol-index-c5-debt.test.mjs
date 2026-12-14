/**
 * @fileoverview Debt cluster C5 (symbol-index / arch-refresh): each case pins one open row so the defect
 * cannot read as success again.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = (...p) => path.join(ROOT, 'scripts', ...p);
const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-debt-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const run = (file, args, { cwd = ROOT, env = {} } = {}) => {
  const r = spawnSync(process.execPath, [file, ...args], {
    cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, AUDIT_DB_URL: '', ...env },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe('cfd36723: strict coverage gate refuses an unknown verdict', () => {
  const envelope = (coverage) => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, '.audit-loop'));
    fs.writeFileSync(path.join(dir, '.audit-loop', 'domain-map.json'), JSON.stringify({ rules: [], coverage: { enforce: true } }));
    fs.writeFileSync(path.join(dir, '.audit-loop', 'domain-deps-observed.json'), JSON.stringify({
      version: 1, refreshId: 'r1', domainMapDigest: 'a'.repeat(64), generatedAt: new Date().toISOString(), deps: {},
      coverage: {
        schemaVersion: 1, measuredAt: new Date().toISOString(), refreshId: 'r1', stale: false, attribution: null,
        extraction: { outcome: 'ok', eligible: 10, cruised: 10, ratio: 1, elapsedMs: 100, edges: { external: 0, selfEdge: 0, escaping: 0, persisted: 5 }, samples: { uncruised: [] } },
        ...coverage,
      },
    }));
    return dir;
  };
  const gate = (dir, strict) => run(script('arch-coverage-gate.mjs'), [], { cwd: dir, env: { ARCH_COVERAGE_REQUIRE_ENVELOPE: strict ? '1' : '' } });
  const unknown = { verdict: { status: 'unknown', reason: 'stale_measurement' } };

  it('strict mode fails (exit 2) on a present verdict of status unknown', () => {
    const r = gate(envelope(unknown), true);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /unknown/i);
  });
  it('CONTROL: default mode still passes an unknown verdict, and strict mode passes a verified one', () => {
    assert.equal(gate(envelope(unknown), false).status, 0);
    assert.equal(gate(envelope({ verdict: { status: 'verified', reason: null } }), true).status, 0);
  });
});

describe('5642d09b: a failed adapter import writes no baseline', () => {
  const repo = () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, '.audit-loop'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.mjs'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { zod: '1' } }));
    fs.writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nname = "x"\n');
    fs.writeFileSync(path.join(dir, '.audit-loop', 'domain-map.json'), JSON.stringify({ rules: [{ pattern: 'src/**', domain: 'core' }] }));
    return dir;
  };
  const map = (dir) => fs.readFileSync(path.join(dir, '.audit-loop', 'domain-map.json'), 'utf8');
  const report = { violations: [{ fromDomain: 'core', toDomain: 'other' }] };

  it('one stack loads and the next fails to import: rejects, domain map untouched', async () => {
    const { generateBaseline } = await import('../scripts/arch-intent-bootstrap.mjs');
    const dir = repo();
    const before = map(dir);
    const load = async (kind) => {
      if (kind === 'python') throw new Error('adapter python failed to load');
      return { module: { default: async () => report } };
    };
    await assert.rejects(() => generateBaseline(dir, { load }), /failed to load/);
    assert.equal(map(dir), before);
  });
  it('no stack has an adapter: writes nothing (never `allowedDeps: {}`)', async () => {
    const { generateBaseline } = await import('../scripts/arch-intent-bootstrap.mjs');
    const dir = repo();
    const before = map(dir);
    await assert.rejects(() => generateBaseline(dir, { load: async () => ({ missing: true }) }), /NOT written/);
    assert.equal(map(dir), before);
  });
  it('an explicit `allowedDeps: {}` (everything forbidden) is never overwritten', async () => {
    const { generateBaseline } = await import('../scripts/arch-intent-bootstrap.mjs');
    const dir = repo();
    fs.writeFileSync(path.join(dir, '.audit-loop', 'domain-map.json'), JSON.stringify({ rules: [{ pattern: 'src/**', domain: 'core' }], allowedDeps: {} }));
    const before = map(dir);
    assert.equal(await generateBaseline(dir, { load: async () => ({ module: { default: async () => report } }) }), false);
    assert.equal(map(dir), before);
  });
  it('CONTROL: adapters that load write the baseline', async () => {
    const { generateBaseline } = await import('../scripts/arch-intent-bootstrap.mjs');
    const dir = repo();
    assert.equal(await generateBaseline(dir, { load: async () => ({ module: { default: async () => report } }) }), true);
    assert.deepEqual(JSON.parse(map(dir)).allowedDeps, { core: ['other'] });
  });
});

describe('64c4f24c / d685e1cc: drift and duplicates read argv the way they validate it', () => {
  const drift = script('symbol-index', 'drift.mjs');
  const dups = script('symbol-index', 'duplicates.mjs');

  it('drift: an unknown flag beside --selfcheck-relocation is refused', () => {
    const r = run(drift, ['--typo', '--selfcheck-relocation']);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /unknown flag "--typo"/);
  });
  it('CONTROL: --selfcheck-relocation alone still prints OK', () => {
    for (const cli of [drift, dups]) assert.equal(run(cli, ['--selfcheck-relocation']).status, 0);
  });
  it('duplicates: options after `--` are refused, not activated', () => {
    const r = run(dups, ['--', '--limit', '1', '--json']);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /follow "--"/);
  });
  it('drift: options after `--` are refused, not activated', async () => {
    const { _internals } = await import('../scripts/symbol-index/drift.mjs');
    assert.throws(() => _internals.parseArgs(['node', 'drift.mjs', '--', '--json']), /follow "--"/);
  });
  it('drift: the --out=<path> form that validation accepts is also applied', async () => {
    const { _internals } = await import('../scripts/symbol-index/drift.mjs');
    assert.equal(_internals.parseArgs(['node', 'drift.mjs', '--out=r.md']).out, 'r.md');
    assert.throws(() => _internals.parseArgs(['node', 'drift.mjs', '--out=']), /non-empty/);
    assert.throws(() => _internals.parseArgs(['node', 'drift.mjs', '--json=false']), /does not take a value/);
  });
  it('duplicates: the --limit=<n> form that validation accepts is also applied', () => {
    const r = run(dups, ['--limit=nope']);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /--limit must be a positive integer/);
  });
});

describe('walk: an unreadable directory is a failure, not a smaller repo', () => {
  it('a readdir error propagates; a missing root included', async () => {
    const { enumerateFiles } = await import('../scripts/lib/symbol-index/file-enumeration.mjs');
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'f'), '');
    assert.throws(() => enumerateFiles(path.join(dir, 'f'), null), /cannot list/);
    assert.throws(() => enumerateFiles(path.join(dir, 'gone'), null), /cannot list/);
  });
});

describe('07ac19f0 / 894719b2 / ce0c4d51 / 4b2ac7b6: extract.mjs is split, one concern per module', () => {
  it('argument parsing, admission, enumeration and graph extraction live in their own modules', async () => {
    const at = (name) => import(`../scripts/lib/symbol-index/${name}.mjs`);
    assert.equal(typeof (await at('extract-args')).parseArgs, 'function');
    assert.equal(typeof (await at('file-admission')).admitFile, 'function');
    assert.equal(typeof (await at('file-enumeration')).enumerateFiles, 'function');
    assert.equal(typeof (await at('import-graph')).extractGraphAndViolations, 'function');
  });
});

describe('3eb088f4: a failed anchor lookup is a fault, not a missing anchor', () => {
  it('finalizeRefreshMode propagates the error instead of promoting to full', async () => {
    const { finalizeRefreshMode } = await import('../scripts/symbol-index/refresh-mode.mjs');
    const logs = [];
    const store = {
      getActiveSnapshot: async () => ({ refreshId: 'p1', activeEmbeddingModel: 'm1' }),
      getRefreshRun: async () => { throw new Error('connection reset'); },
    };
    await assert.rejects(() => finalizeRefreshMode({
      mode: 'incremental', sinceCommit: null, repoId: 'r1', embedProfile: { provenanceId: 'm1' }, logOk: (s) => logs.push(s), store,
    }), /connection reset/);
    assert.deepEqual(logs, []);
  });
  it('getRefreshRun rethrows a query failure rather than answering "no such run"', () => {
    const probe = `const { getRefreshRun } = await import(${JSON.stringify(new URL('../scripts/lib/store/arch/refresh-runs.mjs', import.meta.url).href)});
      const { initLearningStore, isCloudEnabled } = await import(${JSON.stringify(new URL('../scripts/learning-store.mjs', import.meta.url).href)});
      await initLearningStore().catch(() => {});
      if (!await isCloudEnabled()) { process.stdout.write('NOT-ENABLED'); process.exit(0); }
      try { await getRefreshRun('p1', { repoId: 'r1' }); process.stdout.write('NULL'); } catch { process.stdout.write('THREW'); }
      process.exit(0);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: ROOT, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, AUDIT_DB_URL: 'postgres://u:p@127.0.0.1:1/x' },
    });
    assert.equal(r.stdout.trim().split('\n').pop(), 'THREW', r.stderr);
  });
});
