/**
 * Audit depth set by risk: the decision fails closed, and every record of a non-full round says so.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LIGHT_SKIPPED_PASSES, classifyChangeRisk, formatDepthSuffix, parseDepthArg, resolveAuditDepth, stampTieredDepth,
} from '../scripts/lib/audit/audit-depth.mjs';
import { buildGateEvidence } from '../scripts/lib/audit/gate-evidence.mjs';
import { formatTrailerBlock, resolveEvidence, RESERVED_TRAILER_RE } from '../scripts/lib/commit-trailers.mjs';
import { formatAuditSummaryLine } from '../scripts/lib/audit/findings-pipeline.mjs';

let REPO;
const rules = (paths = []) => () => ({ status: paths.length ? 'measured' : 'absent', rules: paths.length ? [{ parsed: { paths } }] : [], problems: [] });
const change = (p, extra = {}) => ({ path: p, changeKind: 'modified', renamedFrom: null, ...extra });
const resolve = (paths, extra = {}) => {
  const changed = paths.map((p) => (typeof p === 'string' ? change(p) : p));
  return resolveAuditDepth({
    changed, subject: changed.map((c) => c.path), scopeMode: 'diff', env: {}, repoRoot: REPO, loadRules: rules(), ...extra,
  });
};

before(() => { REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'depth-')); });
after(() => fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

describe('classifyChangeRisk', () => {
  const kind = (p, globs = []) => classifyChangeRisk(p, { repoRoot: REPO, globs });
  it('names each class, first match winning', () => {
    assert.equal(kind('tests/fixtures/.env'), 'sensitive');
    assert.equal(kind('.claude/rules/x.md'), 'audit-config');
    assert.equal(kind('.github/instructions/x.instructions.md'), 'audit-config');
    assert.equal(kind('tests/a.test.mjs', ['tests/**']), 'rule-scoped');
    assert.equal(kind('tests/a.test.mjs'), 'test');
    assert.equal(kind('docs/plans/a.md'), 'doc');
    assert.equal(kind('scripts/lib/a.mjs'), 'source');
    for (const p of ['AGENTS.md', 'skills/x/SKILL.md', 'docs/audit/shared-references/a.md', 'package.json']) assert.equal(kind(p), 'source', p);
  });
  it('classifies a symlink by the more restrictive of its two names', (t) => {
    fs.mkdirSync(path.join(REPO, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(REPO, 'prod.mjs'), 'x');
    const link = path.join(REPO, 'docs', 'alias.md');
    try { fs.symlinkSync(path.join(REPO, 'prod.mjs'), link); } catch { return t.skip('symlinks unavailable'); }
    try { assert.equal(kind('docs/alias.md'), 'source'); } finally { fs.unlinkSync(link); }
    return undefined;
  });
  it('does not let a doc name hide a test', (t) => {
    fs.mkdirSync(path.join(REPO, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(REPO, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(REPO, 'tests', 'a.test.mjs'), 'x');
    const link = path.join(REPO, 'docs', 't.md');
    try { fs.symlinkSync(path.join(REPO, 'tests', 'a.test.mjs'), link); } catch { return t.skip('symlinks unavailable'); }
    try { assert.equal(kind('docs/t.md'), 'test'); } finally { fs.unlinkSync(link); }
    return undefined;
  });
  it('fails closed when a path cannot be inspected', () => {
    const denied = { lstatSync: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } };
    const d = resolve(['docs/a.md'], { classify: (p, o) => classifyChangeRisk(p, { ...o, fs: denied }) });
    assert.match(d.reason, /classification-error/);
  });
  it('sees through a symlink that escapes the repo', (t) => {
    const link = path.join(REPO, 'notes.md');
    try { fs.symlinkSync(os.tmpdir(), link); } catch { return t.skip('symlinks unavailable'); }
    try { assert.equal(kind('notes.md'), 'sensitive'); } finally { fs.unlinkSync(link); }
    return undefined;
  });
});

describe('resolveAuditDepth', () => {
  it('is light only for an all-low-risk diff, and skips only the high passes', () => {
    const d = resolve(['docs/a.md']);
    assert.equal(d.depth, 'light');
    assert.deepEqual(d.skippedPasses, [...LIGHT_SKIPPED_PASSES]);
  });
  it('keeps tests full under auto and light only when asked', () => {
    assert.match(resolve(['tests/a.test.mjs']).reason, /tests need --depth light/);
    assert.equal(resolve(['tests/a.test.mjs'], { requested: 'light' }).depth, 'light');
  });
  it('refuses light when any file is elevated', () => {
    const d = resolve(['docs/a.md', 'scripts/a.mjs'], { requested: 'light' });
    assert.equal(d.depth, 'full');
    assert.match(d.reason, /^light-refused: 1 elevated/);
  });
  it('classifies rename sources, excluded files and the audit subject', () => {
    assert.equal(resolve([change('tests/a.test.mjs', { renamedFrom: 'scripts/a.mjs' })], { requested: 'light' }).depth, 'full');
    assert.equal(resolve([change('scripts/a.mjs', { renamedFrom: 'tests/a.test.mjs' })], { requested: 'light' }).depth, 'full');
    assert.equal(resolve(['docs/a.md'], { excluded: { infra: ['scripts/x.mjs'], user: [] } }).depth, 'full');
    assert.equal(resolve(['docs/a.md'], { subject: ['scripts/referenced.mjs'] }).depth, 'full');
  });
  it('fails closed on everything it cannot establish', () => {
    const full = (extra, re) => {
      const d = resolve(['docs/a.md'], extra);
      assert.equal(d.depth, 'full', String(re));
      assert.match(d.reason, re);
    };
    full({ env: { AUDIT_DEPTH: 'full' } }, /forced/);
    full({ requested: 'full' }, /forced/);
    full({ scopeMode: 'plan' }, /scope-plan/);
    full({ scopeMode: 'full' }, /scope-full/);
    full({ changed: [] }, /no-diff-scope/);
    full({ changed: null }, /no-diff-scope/);
    full({ subject: null }, /unbounded-subject/);
    full({ changed: [change('docs/a.md', { kindKnown: false })] }, /change-kinds-unknown/);
    full({ loadRules: () => ({ status: 'unmeasured', rules: [], problems: [] }) }, /path-rules-unmeasured/);
    full({ classify: () => { throw new Error('boom'); } }, /classification-error/);
    full({ loadRules: () => { throw new Error('boom'); } }, /classification-error/);
  });
  it('gives an invalid argument the full round', () => {
    assert.match(resolve(['docs/a.md'], { requested: 'ful' }).reason, /invalid-depth/);
    assert.equal(resolve(['docs/a.md'], { env: { AUDIT_DEPTH: 'light' } }).depth, 'full');
  });
  it('labels an explicit --passes filter custom, never full', () => {
    assert.equal(resolve(['scripts/a.mjs'], { passFilter: ['structure'] }).depth, 'custom');
  });
  it('every pass that runs at high reasoning is skipped by a light round', () => {
    const src = fs.readFileSync(new URL('../scripts/lib/audit/legacy-production-audit.mjs', import.meta.url), 'utf8');
    const owners = [...src.matchAll(/computePassLimits\([^;]*'high'\)/g)].map((m) => {
      const gates = [...src.slice(0, m.index).matchAll(/shouldRunPass\('([a-z-]+)'\)/g)];
      return gates.at(-1)?.[1];
    });
    // Exact, so a new high-reasoning call site fails here and gets looked at, however it is gated.
    assert.equal(owners.length, 4, `high-reasoning call sites: ${owners.join(', ')}`);
    for (const pass of owners) assert.ok(LIGHT_SKIPPED_PASSES.includes(pass), `${pass} runs high and is not skipped by light`);
  });
});

describe('--depth', () => {
  it('accepts the three values and refuses anything else', () => {
    assert.equal(parseDepthArg([], {}).requested, 'auto');
    assert.equal(parseDepthArg(['--depth', 'light'], {}).requested, 'light');
    assert.ok(parseDepthArg(['--depth'], {}).error);
    assert.ok(parseDepthArg(['--depth=full'], {}).error);
    assert.ok(parseDepthArg(['--depth', 'light', '--depth', 'full'], {}).error);
    assert.ok(parseDepthArg(['--depth', 'ful'], {}).error);
    assert.ok(parseDepthArg([], { AUDIT_DEPTH: 'light' }).error);
    assert.equal(parseDepthArg([], { AUDIT_DEPTH: 'full' }).requested, 'auto');
  });
});

describe('the record of a round', () => {
  const summary = (depth) => formatAuditSummaryLine({ verdict: 'PASS', high: 0, medium: 0, low: 0, latencyMs: 1000, depth });
  it('suffixes the summary line for every non-full depth and keeps its leading shape', () => {
    for (const depth of ['light', 'custom', 'unclassified']) {
      assert.match(summary({ depth, reason: 'r' }), new RegExp(`^Verdict: PASS \\| H:0 M:0 L:0 \\| 1s \\| depth: ${depth} \\(r\\)`));
    }
    assert.doesNotMatch(summary({ depth: 'full', reason: 'r' }), /depth/);
    assert.equal(formatDepthSuffix(null), '');
    assert.equal(stampTieredDepth({})._depth.depth, 'unclassified');
  });

  const marker = (auditDepth) => buildGateEvidence({ runId: '11111111-1111-4111-8111-111111111111', auditedBranch: null, auditDepth });
  it('writes only a known depth to the gate evidence, and never defaults to full', () => {
    assert.equal(marker('light').auditDepth, 'light');
    assert.ok(!Object.hasOwn(marker(null), 'auditDepth'));
    assert.equal(marker('deep').auditDepth, 'unclassified');
  });

  const read = (auditDepth) => resolveEvidence({
    auditRunPath: 'x', headCommitTs: 0,
    fsMod: { readFileSync: () => JSON.stringify({ ...marker(null), ...(auditDepth === undefined ? {} : { auditDepth }) }) },
  });
  it('reads an unknown depth as unclassified without invalidating the marker', () => {
    assert.equal(read(undefined).auditDepth, undefined);
    assert.equal(read('custom').auditDepth, 'custom');
    for (const bad of ['deep', 42]) {
      const r = read(bad);
      assert.equal(r.auditDepth, 'unclassified');
      assert.equal(r.state, 'fresh');
    }
  });

  const trailers = (extra) => formatTrailerBlock({ skill: 'ship', models: ['m'], gate: 'converged', runId: 'r', ...extra }).join('\n');
  it('emits AI-Audit-Depth for a non-full round bound to a run id, and nothing otherwise', () => {
    for (const d of ['light', 'custom', 'unclassified']) assert.match(trailers({ auditDepth: d }), new RegExp(`AI-Audit-Depth: ${d}`));
    for (const extra of [{ auditDepth: 'full' }, {}, { auditDepth: 'light', runId: null }]) assert.doesNotMatch(trailers(extra), /AI-Audit-Depth/);
    assert.match('AI-Audit-Depth: full', RESERVED_TRAILER_RE);
  });
});
