/**
 * Registry tests: schema strictness, glob semantics, and the FILESYSTEM CENSUS - every gate-defining file that git tracks
 * must be registered. The census iterates the tracked tree, the only side that can see a file no list mentions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectImportClosure } from '../scripts/lib/module-graph.mjs';
import {
  parseRegistry, globToRegExp, matchEntry, expandRegistry, gateEntryPoints, gateSpawns, CLASSIFIER_KINDS, REGISTRY_PATH,
} from '../scripts/lib/gate-provenance/registry.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
const loaded = parseRegistry(fs.readFileSync(path.join(ROOT, REGISTRY_PATH), 'utf8'));

/** Candidate gate-defining files, derived from the tracked tree by shape - never from the registry. */
function candidates(files) {
  return files.filter((f) => !f.startsWith('docs/') && !f.startsWith('tests/') && (
    /(^|\/)[^/]*baseline\.json$/.test(f)
    || /^scripts\/gate-contracts\/.+\.json$/.test(f)
    || /^skills\/[^/]+\/gate-contract\.json$/.test(f)
    || f === '.anthropic-pin-census.json'
  ));
}
const unregistered = (registry, files) => candidates(files).filter((f) => !matchEntry(registry, f));

test('the committed registry parses', () => {
  assert.ok(loaded.ok, loaded.ok ? '' : loaded.error);
  assert.ok(loaded.registry.files.every((e) => CLASSIFIER_KINDS.includes(e.kind)));
});

test('schema is strict: an unknown field or kind fails to parse', () => {
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [], gates: [], extra: 1 })).ok, false);
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [{ path: 'a', kind: 'mystery' }], gates: [] })).ok, false);
  assert.equal(parseRegistry(JSON.stringify({ version: 2, files: [], gates: [] })).ok, false);
  assert.equal(parseRegistry(null).ok, false);
  assert.equal(parseRegistry('{nope').ok, false);
});

test('a duplicate path or gate id fails to parse (matching is first-wins, the diff is last-wins: audit R4 H6)', () => {
  const g = { id: 'g', argv: ['scripts/x.mjs'] };
  const dupPath = parseRegistry(JSON.stringify({ version: 1, files: [{ path: 'a.json', kind: 'opaque' }, { path: 'a.json', kind: 'numeric-cap' }], gates: [] }));
  assert.equal(dupPath.ok, false);
  assert.match(dupPath.error, /duplicate path "a\.json"/);
  const dupGate = parseRegistry(JSON.stringify({ version: 1, files: [], gates: [g, g] }));
  assert.equal(dupGate.ok, false);
  assert.match(dupGate.error, /duplicate gate id "g"/);
  // negative control: distinct paths and ids parse
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [{ path: 'a.json', kind: 'opaque' }, { path: 'b.json', kind: 'opaque' }], gates: [g] })).ok, true);
});

test('glob: * stays in a segment, ** crosses segments, regex metacharacters are literal', () => {
  assert.ok(globToRegExp('skills/*/gate-contract.json').test('skills/plan/gate-contract.json'));
  assert.ok(!globToRegExp('skills/*/gate-contract.json').test('skills/a/b/gate-contract.json'));
  assert.ok(globToRegExp('scripts/lib/gate-honesty/**').test('scripts/lib/gate-honesty/x/y.mjs'));
  assert.ok(!globToRegExp('a.json').test('aXjson'));
});

test('an exact entry beats a glob', () => {
  const r = parseRegistry(JSON.stringify({ version: 1, gates: [], files: [{ path: 'g/*.json', kind: 'contract-set' }, { path: 'g/_x.json', kind: 'set-of-allowances' }] })).registry;
  assert.equal(matchEntry(r, 'g/_x.json').kind, 'set-of-allowances');
  assert.equal(matchEntry(r, 'g/y.json').kind, 'contract-set');
  assert.equal(matchEntry(r, 'other.json'), null);
});

test('CENSUS: every tracked baseline / contract file is registered', () => {
  const missing = unregistered(loaded.registry, tracked);
  assert.deepEqual(missing, [], `unregistered gate-defining files: ${missing.join(', ')} - add them to ${REGISTRY_PATH}`);
  assert.ok(candidates(tracked).length >= 40, 'the census must actually see the gate files (vacuous-pass guard)');
});

test('CENSUS negative control: an unregistered baseline fixture IS caught', () => {
  const fake = [...tracked, '.brand-new-baseline.json', 'scripts/gate-contracts/zzz-new.json', 'skills/zzz/gate-contract.json'];
  // The glob entries cover the two contract paths; the root baseline has no entry, so exactly it is reported.
  assert.deepEqual(unregistered(loaded.registry, fake), ['.brand-new-baseline.json']);
  const emptied = { ...loaded.registry, files: [] };
  assert.ok(unregistered(emptied, tracked).length >= 40, 'with an empty registry everything is unregistered');
});

test('the plan-mandated paths and install inputs are all covered', () => {
  const must = [
    'scripts/check-gate-contracts.mjs', 'scripts/lib/prompt-seeds.mjs', 'scripts/lib/audit/round-cap.mjs', '.test-tiers.json',
    '.windowed-views.json', '.own-model-coverage.json', 'package.json', 'package-lock.json', '.npmrc',
    'scripts/gate-provenance.mjs', 'scripts/lib/gate-provenance/classify.mjs', 'scripts/lib/gate-provenance/registry.mjs',
    '.github/workflows/full-suite.yml', REGISTRY_PATH, 'scripts/lib/gate-honesty/schema.mjs',
  ];
  for (const f of must) assert.ok(matchEntry(loaded.registry, f), `not registered: ${f}`);
});

test('every gate entry point is tracked and its import closure fully resolves', () => {
  const set = new Set(tracked);
  const entries = gateEntryPoints(loaded.registry);
  assert.ok(entries.length >= 5);
  for (const e of entries) assert.ok(set.has(e), `gate entry point not tracked: ${e}`);
  const closure = collectImportClosure({ entryPoints: entries, repoFiles: set, readFile: (p) => (set.has(p) ? fs.readFileSync(path.join(ROOT, p), 'utf8') : null) });
  assert.deepEqual(closure.unresolved, [], 'unresolved imports in a gate closure would be silently left on PR code');
  assert.ok(closure.files.length > entries.length);
});

test('expandRegistry returns exactly the tracked files an entry covers', () => {
  const m = expandRegistry(loaded.registry, tracked);
  assert.ok(m.has('.file-size-baseline.json'));
  assert.equal(m.get('.file-size-baseline.json').kind, 'numeric-cap');
  assert.ok(![...m.keys()].some((f) => f.startsWith('docs/')));
});

test('glob: ** is segment-aware - a/**/b matches zero, one and many middle segments and never a/foob', () => {
  const re = globToRegExp('a/**/b');
  assert.ok(re.test('a/b'), 'zero middle segments');
  assert.ok(re.test('a/x/b'), 'one');
  assert.ok(re.test('a/x/y/z/b'), 'many');
  assert.ok(!re.test('a/foob'), 'a/foob is not a/**/b');
  assert.ok(!re.test('a/xb'));
  assert.ok(!re.test('ab'));
  assert.ok(globToRegExp('**/x.json').test('x.json'));
  assert.ok(globToRegExp('**/x.json').test('p/q/x.json'));
  assert.ok(!globToRegExp('**/x.json').test('p/qx.json'));
  assert.ok(globToRegExp('a/**').test('a/b/c'));
});

// ── census: gate entry points and contract implementations ──────────────────────────────────────────────────────────
import { protectedClosure, subprocessScripts } from '../scripts/lib/gate-provenance/protected-set.mjs';

const trackedSet = new Set(tracked);
const readTracked = (p) => (trackedSet.has(p) ? fs.readFileSync(path.join(ROOT, p), 'utf8') : null);

/** Registry gate entry points that are not tracked files. */
const missingEntryPoints = (registry, files) => gateEntryPoints(registry).filter((p) => !files.has(p));

/** Contract implementation paths neither registered nor in the protected closure of the gate entry points. */
function uncoveredImplementations(registry, files, read, contracts) {
  // Entry points AND declared spawns: both are roots of the protected set (snapshot.computeProtected).
  const closure = new Set(protectedClosure({ entryPoints: [...gateEntryPoints(registry), ...gateSpawns(registry)].filter((p) => files.has(p)), repoFiles: files, readFile: read }).files);
  const out = new Set();
  for (const doc of contracts) for (const g of doc.gates ?? []) {
    if (typeof g.implementation === 'string' && !matchEntry(registry, g.implementation) && !closure.has(g.implementation)) out.add(g.implementation);
  }
  return [...out].sort();
}
const realContracts = () => tracked
  .filter((f) => /^scripts\/gate-contracts\/.+\.json$|^skills\/[^/]+\/gate-contract\.json$/.test(f))
  .map((f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')));

test('CENSUS: every gate entry point named in the registry gate list exists; a fixture with a ghost entry fails', () => {
  assert.deepEqual(missingEntryPoints(loaded.registry, trackedSet), []);
  const ghost = { ...loaded.registry, gates: [...loaded.registry.gates, { id: 'ghost', argv: ['scripts/no-such-gate.mjs'] }] };
  assert.deepEqual(missingEntryPoints(ghost, trackedSet), ['scripts/no-such-gate.mjs']);
});

test('CENSUS: every contract implementation path is registered or inside the protected closure; a fixture fails', () => {
  const contracts = realContracts();
  assert.ok(contracts.length >= 20, 'the census must actually read the contracts (vacuous-pass guard)');
  assert.deepEqual(uncoveredImplementations(loaded.registry, trackedSet, readTracked, contracts), []);
  const fixture = [...contracts, { gates: [{ id: 'new', implementation: 'scripts/brand-new-gate.mjs' }] }];
  assert.deepEqual(uncoveredImplementations(loaded.registry, trackedSet, readTracked, fixture), ['scripts/brand-new-gate.mjs']);
  assert.ok(uncoveredImplementations({ ...loaded.registry, files: [] }, trackedSet, readTracked, contracts).length > 0, 'an empty registry leaves implementations uncovered');
});

test('protected closure follows spawned helper scripts (literal paths in a spawn-calling module), recursively', () => {
  const files = new Set(['scripts/g.mjs', 'scripts/h.mjs', 'scripts/lib/dep.mjs', 'scripts/unrelated.mjs']);
  const src = {
    'scripts/g.mjs': 'import { spawnSync } from "node:child_process";\nspawnSync(process.execPath, ["scripts/h.mjs"]);\n',
    'scripts/h.mjs': 'import "./lib/dep.mjs";\n',
    'scripts/lib/dep.mjs': 'export const d = 1;\n',
    'scripts/unrelated.mjs': 'export const u = 1;\n',
  };
  const c = protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => src[p] ?? null });
  assert.deepEqual(c.files, ['scripts/g.mjs', 'scripts/h.mjs', 'scripts/lib/dep.mjs']);
  assert.deepEqual(c.helpers, ['scripts/h.mjs']);
  // A literal in a module that does NOT spawn anything is not a helper (no process-spawning call in sight).
  const quiet = { ...src, 'scripts/g.mjs': 'export const p = "scripts/h.mjs";\n' };
  assert.deepEqual(protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => quiet[p] ?? null }).helpers, []);
});

// ── protected set: aliased spawns, union expansion, contract implementations as roots ───────────────────────────────────
import { computeProtected } from '../scripts/lib/gate-provenance/snapshot.mjs';

const fakeSide = (registry, contents) => {
  const files = Object.keys(contents).sort();
  const set = new Set(files);
  return { registry, files, set, read: (p) => (set.has(p) ? contents[p] : null) };
};
const regOf = (files, gates = []) => parseRegistry(JSON.stringify({ version: 1, files, gates })).registry;

test('the hidden-window wrapper counts as child_process for spawn detection, in every import form', () => {
  const files = new Set(['scripts/x.mjs']);
  const run = "\nspawn(process.execPath, ['scripts/x.mjs']);";
  for (const load of [
    "import { spawn } from '../child-process.mjs';",
    "import { spawn } from './lib/child-process.mjs';",
    "export { spawn } from '../../lib/child-process.mjs';",
    "const { spawn } = require('./child-process.mjs');",
    "const { spawn } = await import('./child-process.mjs');",
    'const { spawn } = await import(`./child-process.mjs`);',
    "import { spawn } from /* the wrapper that hides the window */\n  './child-process.mjs';",
    'const { spawn } = await import(`node:child_process`);',
  ]) assert.deepEqual(subprocessScripts(load + run, files), ['scripts/x.mjs'], load);
  for (const other of [
    "import { spawn } from './not-child-process.mjs';",
    "// import { spawn } from './child-process.mjs';",
    "const note = 'child-process.mjs';",
  ]) assert.deepEqual(subprocessScripts(other + run, files), [], other);
});

test('aliased spawns: a module importing child_process under ANY binding that names a script literal spawns it', () => {
  const files = new Set(['scripts/g.mjs', 'scripts/h.mjs']);
  const helpers = (src) => protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => ({ 'scripts/g.mjs': src, 'scripts/h.mjs': 'export const h = 1;\n' }[p] ?? null) }).helpers;
  assert.deepEqual(helpers('import { spawnSync as run } from "node:child_process";\nrun(process.execPath, ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'renamed named import');
  assert.deepEqual(helpers('import * as cp from "child_process";\nconst go = cp.spawnSync;\ngo(process.execPath, ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'namespace import, called through another name');
  assert.deepEqual(helpers('import cp from "node:child_process";\nconst { fork: f } = cp;\nf("scripts/h.mjs");\n'), ['scripts/h.mjs'], 'default import');
  assert.deepEqual(helpers('const cp = require("node:child_process");\ncp.execFileSync("node", ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'require');
  assert.deepEqual(helpers('const cp = await import("node:child_process");\ncp.spawn("node", ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'dynamic import');
  assert.deepEqual(helpers('export const where = "scripts/h.mjs";\n'), [], 'a literal in a module with no child_process import is not a spawn');
  // audit R5 H2: whitespace before the call paren is valid JavaScript
  assert.deepEqual(helpers('const cp = await import ("node:child_process");\ncp.spawn("node", ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'spaced dynamic import');
  assert.deepEqual(helpers('const cp = require ("child_process");\ncp.spawn("node", ["scripts/h.mjs"]);\n'), ['scripts/h.mjs'], 'spaced require');
});

test('a gate root the BASE registry names but the base tree lacks is reported, never silently dropped (audit R5 H1)', () => {
  const reg = regOf([], [{ id: 'g', argv: ['scripts/gone.mjs'] }]);
  const side = { registry: reg, files: ['scripts/other.mjs'], set: new Set(['scripts/other.mjs']), read: () => 'export const x = 1;\n' };
  assert.deepEqual(computeProtected(side, side).missingEntryPoints, ['scripts/gone.mjs']);
  const present = { ...side, files: ['scripts/gone.mjs'], set: new Set(['scripts/gone.mjs']) };
  assert.deepEqual(computeProtected(present, present).missingEntryPoints, [], 'negative control: a present root is not reported');
});

test('union expansion: a registered path that exists in only ONE revision is protected, from either registry', () => {
  const baseReg = regOf([{ path: 'gc/*.json', kind: 'contract-set' }, { path: 'only-base.json', kind: 'opaque' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const headReg = regOf([{ path: 'only-head.json', kind: 'opaque' }, { path: 'scripts/g.mjs', kind: 'opaque' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const base = fakeSide(baseReg, { 'scripts/g.mjs': 'export const g = 1;\n', 'only-base.json': '{}' });
  // The PR adds gc/new.json (governed by a BASE glob), adds only-head.json, deletes only-base.json, and shrinks the registry.
  const head = fakeSide(headReg, { 'scripts/g.mjs': 'export const g = 1;\n', 'gc/new.json': '{"gates":[]}', 'only-head.json': '{}' });
  const p = computeProtected(base, head).protectedPaths;
  assert.ok(p.includes('gc/new.json'), 'base registry expanded over the HEAD inventory');
  assert.ok(p.includes('only-base.json'), 'base registry over the base inventory (deleted by the PR)');
  assert.ok(p.includes('only-head.json'), 'head registry over the head inventory');
  const lone = fakeSide(headReg, { 'scripts/g.mjs': 'x', 'only-base.json': '{}', 'only-head.json': '{}' });
  assert.ok(computeProtected(base, lone).protectedPaths.includes('only-head.json'), 'head registry expanded over a head inventory without it in base');
  const baseOnly = fakeSide(baseReg, { 'scripts/g.mjs': 'x' });
  const headHas = fakeSide(baseReg, { 'scripts/g.mjs': 'x', 'only-base.json': '{}' });
  assert.ok(computeProtected(baseOnly, headHas).protectedPaths.includes('only-base.json'), 'a registered path present only at head, same registry');
});

test('contract implementations seed the closure, not only gate entry points', () => {
  const reg = regOf([{ path: 'gc/*.json', kind: 'contract-set' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const contents = {
    'scripts/g.mjs': 'export const g = 1;\n',
    'gc/a.json': JSON.stringify({ version: 1, gates: [{ id: 'x', implementation: 'scripts/impl.mjs' }, { id: 'doc', kind: 'document-only' }] }),
    'scripts/impl.mjs': 'import "./lib/dep.mjs";\n',
    'scripts/lib/dep.mjs': 'export const d = 1;\n',
    'scripts/unrelated.mjs': 'export const u = 1;\n',
  };
  const side = fakeSide(reg, contents);
  const p = computeProtected(side, side);
  assert.ok(p.closure.includes('scripts/impl.mjs'), 'the contract implementation is a root');
  assert.ok(p.closure.includes('scripts/lib/dep.mjs'), 'and so is its import closure');
  assert.ok(!p.protectedPaths.includes('scripts/unrelated.mjs'));
  const broken = fakeSide(reg, { ...contents, 'gc/a.json': '{not json' });
  assert.doesNotThrow(() => computeProtected(broken, broken), 'an unparseable contract is the classifier job (unknown), not a crash here');
});

// ── Actions output: nothing untrusted may start a workflow command ──────────────────────────────────────────────────────
import { formatReport, summaryLine } from '../scripts/lib/gate-provenance/analyze.mjs';

test('Actions injection: a filename with a newline then ::error::x cannot start a workflow command line', () => {
  const evil = 'src/a\n::error::pwned\r\n::set-output name=x::y';
  const report = {
    contractVersion: 1, mode: 'observe', base: 'b'.repeat(40), head: 'a'.repeat(40), state: 'violation',
    reason: `the gate diff is loosening and not authorized: touches files outside the protected set: ${evil}`,
    classification: { verdict: 'loosening', files: [{ path: evil, kind: 'opaque', verdict: 'loosening', reasons: [`loosening: entry removed: ${evil}`] }] },
    authorization: { state: 'not-authorized', reasons: [`gh said: ${evil}`] },
    gateRuns: { state: 'unmeasured', reason: `boom ${evil}`, runs: [] },
    unmeasuredParts: [`gh text ${evil}`],
  };
  for (const text of [formatReport(report), summaryLine(report)]) {
    for (const line of text.split('\n')) assert.ok(!/^::/.test(line), `a line starts a workflow command: ${JSON.stringify(line)}`);
    assert.ok(!text.includes('\r'), 'no carriage return survives');
  }
  assert.equal(summaryLine(report).includes('\n'), false, 'the notice summary is a single line');
  assert.ok(summaryLine(report).includes('%0A'), 'the newline is Actions-escaped rather than dropped');
});

// ── audit round 3 ──────────────────────────────────────────────────────────────────────────────────────────────────────
test('structural: the CI step never passes --shadow and executes no PR-controlled code', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/full-suite.yml'), 'utf8');
  const step = wf.slice(wf.indexOf('- name: Gate provenance'), wf.indexOf('- run: npm ci'));
  assert.ok(step.includes('gate-provenance.mjs') && step.includes('--mode observe'), 'precondition: the step is where we think it is');
  assert.equal(step.includes('--shadow'), false, 'the shadow run executes PR code; CI must not request it');
  assert.ok(wf.indexOf('- name: Gate provenance') < wf.indexOf('- run: npm ci'), 'and it still runs before the PR npm ci');
  // audit R5 H5: the head sha is fetched (or reported unmeasured) before it is passed on, like the base sha
  assert.match(step, /git cat-file -e "\$HEAD_SHA\^\{commit\}"/);
  assert.match(step, /head sha \$HEAD_SHA is not fetchable/);
});

test('read vs parse: a read failure PROPAGATES (unmeasured); only a parse failure is an invalid contract', () => {
  const reg = regOf([{ path: 'gc/*.json', kind: 'contract-set' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const mk = (read) => ({ registry: reg, files: ['gc/a.json', 'scripts/g.mjs'], set: new Set(['gc/a.json', 'scripts/g.mjs']), read });
  const ok = (p) => (p === 'gc/a.json' ? '{"gates":[]}' : 'export const g = 1;\n');
  assert.doesNotThrow(() => computeProtected(mk(ok), mk(ok)));
  const unparseable = (p) => (p === 'gc/a.json' ? '{not json' : 'export const g = 1;\n');
  assert.doesNotThrow(() => computeProtected(mk(unparseable), mk(unparseable)), 'a parse failure is the classifier job');
  const failing = (p) => { if (p === 'gc/a.json') { const e = new Error('git show failed'); e.code = 'GIT_READ_FAILED'; throw e; } return 'export const g = 1;\n'; };
  assert.throws(() => computeProtected(mk(failing), mk(failing)), /git show failed/, 'a read failure must not be swallowed as an invalid contract');
});

test('authorizedPaths is the BASE registry protected set only; the union stays for the verdict overlay', () => {
  const baseReg = regOf([{ path: 'caps.json', kind: 'numeric-cap' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const headReg = regOf([{ path: 'caps.json', kind: 'numeric-cap' }, { path: 'src/new.json', kind: 'opaque' }], [{ id: 'g', argv: ['scripts/g.mjs'] }]);
  const base = fakeSide(baseReg, { 'caps.json': '{}', 'scripts/g.mjs': 'export const g = 1;\n' });
  const head = fakeSide(headReg, { 'caps.json': '{}', 'scripts/g.mjs': 'export const g = 1;\n', 'src/new.json': '{}' });
  const p = computeProtected(base, head);
  assert.ok(p.protectedPaths.includes('src/new.json'), 'the union keeps the head-registered path in the overlay');
  assert.ok(!p.authorizedPaths.includes('src/new.json'), 'but a PR cannot widen what its own change is allowed to touch');
  assert.ok(p.authorizedPaths.includes('caps.json') && p.authorizedPaths.includes('scripts/g.mjs'));
});

test('recursive census: scripts/gate-contracts/** is covered, proven on a nested fixture', () => {
  const nested = 'scripts/gate-contracts/sub/deep.json';
  const files = [...tracked, nested];
  assert.deepEqual(unregistered(loaded.registry, files), [], 'the committed registry covers a nested contract');
  const flatOnly = { ...loaded.registry, files: loaded.registry.files.map((e) => (e.path.startsWith('scripts/gate-contracts/') && e.path.endsWith('*.json') ? { ...e, path: 'scripts/gate-contracts/*.json' } : e)) };
  assert.deepEqual(unregistered(flatOnly, files), [nested], 'a one-level glob misses it, so the census would have caught the gap');
});

test('spawns: a registry gate may declare helpers the scanner cannot see; they join the protected set with their closure', () => {
  const reg = regOf([], [{ id: 'g', argv: ['scripts/g.mjs'], spawns: ['scripts/dyn.mjs'] }]);
  const contents = { 'scripts/g.mjs': 'export const g = 1;\n', 'scripts/dyn.mjs': 'import "./lib/d.mjs";\n', 'scripts/lib/d.mjs': 'export const d = 1;\n', 'scripts/other.mjs': 'x' };
  const side = fakeSide(reg, contents);
  const p = computeProtected(side, side);
  assert.ok(p.closure.includes('scripts/dyn.mjs') && p.closure.includes('scripts/lib/d.mjs'));
  assert.ok(!p.closure.includes('scripts/other.mjs'));
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [], gates: [{ id: 'g', argv: ['a.mjs'], spawns: ['b.mjs'] }] })).ok, true);
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [], gates: [{ id: 'g', argv: ['a.mjs'], spawnz: ['b.mjs'] }] })).ok, false, 'strict schema: a misspelt field is refused');
  assert.equal(parseRegistry(JSON.stringify({ version: 1, files: [], gates: [{ id: 'g', argv: ['a.mjs'], spawns: 'b.mjs' }] })).ok, false);
});

// Comments stripped: a closure module that merely MENTIONS a script in prose must not be what protects the reviewers.
test('the auditor and the final reviewer are protected by declaration and imports, not by a comment', async () => {
  const { loadSide, computeProtected } = await import('../scripts/lib/gate-provenance/snapshot.mjs');
  const side = loadSide(ROOT, 'HEAD');
  const bare = (p) => (p === REGISTRY_PATH ? fs.readFileSync(path.join(ROOT, p), 'utf8')
    : readTracked(p)?.replace(/^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '') ?? null);
  const stripped = { ...side, read: (p) => (side.set.has(p) ? bare(p) : null), registry: loaded.registry };
  const prot = new Set(computeProtected(stripped, stripped).protectedPaths);
  for (const f of ['scripts/openai-audit.mjs', 'scripts/lib/audit/tiered-pipeline.mjs', 'scripts/gemini-review.mjs', 'scripts/lib/final-review/transport.mjs']) {
    assert.ok(prot.has(f), `${f} left the protected set`);
  }
});

test('a script path split across several join arguments is a spawned helper', () => {
  const files = new Set(['scripts/g.mjs', 'scripts/lib/a.mjs', 'scripts/b.mjs']);
  const src = "import { spawnSync } from 'node:child_process';\n"
    + "spawnSync(process.execPath, [join(root, 'scripts', 'lib', 'a.mjs')]);\n"
    + "spawnSync(process.execPath, [join(root, 'scripts', 'b.mjs'), 'x.mjs']);\n";
  const c = protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => (p === 'scripts/g.mjs' ? src : 'export const x = 1;\n') });
  assert.deepEqual(c.helpers, ['scripts/b.mjs', 'scripts/lib/a.mjs']);
});

test('a join whose first literal is itself a path under scripts is followed', () => {
  const files = new Set(['scripts/g.mjs', 'scripts/lib/verify.mjs', 'scripts/up.mjs', 'scripts/slash.mjs', 'scripts/dot.mjs', 'scripts/noted.mjs', 'scripts/lib/split.mjs', 'scripts/moved.mjs']);
  const src = "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, [join(process.cwd(), 'scripts/lib', 'verify.mjs')]);\n"
    + "spawnSync(process.execPath, [join('scripts', 'lib', '..', 'up.mjs')]);\n"
    + "spawnSync(process.execPath, [join('scripts/', 'slash.mjs'), join('./scripts', 'dot.mjs')]);\n"
    + "spawnSync(process.execPath, [join('scripts', /* \'other\' */ 'noted.mjs')]);\n"
    + "spawnSync(process.execPath, [join('scripts', 'lib//',\n 'split.mjs'), join('scripts', 'placeholder.mjs', '..', 'moved.mjs')]);\n";
  const c = protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => (p === 'scripts/g.mjs' ? src : 'export const x = 1;\n') });
  assert.deepEqual(c.helpers, ['scripts/dot.mjs', 'scripts/lib/split.mjs', 'scripts/lib/verify.mjs', 'scripts/moved.mjs', 'scripts/noted.mjs', 'scripts/slash.mjs', 'scripts/up.mjs']);
});

test('a script only a COMMENT mentions is not a spawned helper: protection never rests on prose', () => {
  const files = new Set(['scripts/g.mjs', 'scripts/real.mjs', 'scripts/noted.mjs']);
  const src = "import { spawnSync } from 'node:child_process';\n// see 'scripts/noted.mjs'\n/* also `scripts/noted.mjs` */\nspawnSync(process.execPath, ['scripts/real.mjs']);\n";
  const c = protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => (p === 'scripts/g.mjs' ? src : 'export const x = 1;\n') });
  assert.deepEqual(c.helpers, ['scripts/real.mjs']);
  const prose = "// import { spawnSync } from 'node:child_process';\nexport const s = 'scripts/noted.mjs';\n";
  assert.deepEqual(protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: files, readFile: (p) => (p === 'scripts/g.mjs' ? prose : 'export const x = 1;\n') }).helpers, [], 'nor does a commented-out import make a module a spawner');
});

// ── helper forms the literal scan used to miss: a command string, a non-.mjs helper, a local spawn wrapper ──────────────
const CP = 'import { execSync } from "node:child_process";\n';
const closureOf = (sources) => protectedClosure({ entryPoints: ['scripts/g.mjs'], repoFiles: new Set(Object.keys(sources)), readFile: (p) => sources[p] ?? null });

test('a helper named inside a shell-command string joins the protected set', () => {
  const files = new Set(['scripts/h.mjs', 'scripts/x.sh']);
  for (const [body, want] of [
    ['execSync("node scripts/h.mjs --flag");', ['scripts/h.mjs']],
    ['execSync("node --no-warnings ./scripts/h.mjs");', ['scripts/h.mjs']],
    ['execSync(`node scripts/h.mjs --n ${n}`);', ['scripts/h.mjs']],
    ['execSync("cd a && bash scripts/x.sh");', ['scripts/x.sh']],
    ['execSync("scripts/x.sh --fast");', ['scripts/x.sh']],
    ['execSync("NODE_ENV=test ./scripts/x.sh");', ['scripts/x.sh']],
    ['execSync(\'node --require "$(pwd)/preload.cjs" --trace-warnings scripts/h.mjs\');', ['scripts/h.mjs']],
    ['execSync("(scripts/x.sh)");', ['scripts/x.sh']],
    ['const note = "see scripts/h.mjs for why";', ['scripts/h.mjs']],
    ['execSync("cd a && CI=1 LANG= exec scripts/x.sh");', ['scripts/x.sh']],
    ['execSync("node.exe scripts\\\\h.mjs");', ['scripts/h.mjs']],
    ['execSync("node -r ./preload.cjs scripts/h.mjs");', ['scripts/h.mjs']],
    ['execSync("node --import ./bootstrap.mjs ./scripts/h.mjs");', ['scripts/h.mjs']],
    ['execSync("node scripts/h.mjs scripts/x.sh");', ['scripts/h.mjs', 'scripts/x.sh']],
    ['execSync(`"${process.execPath}" scripts/h.mjs`);', ['scripts/h.mjs']],
  ]) assert.deepEqual(subprocessScripts(CP + body, files), want, body);
  for (const body of [
    'execSync("node scripts/h.mjs.bak");',
    'execSync("node myscripts/h.mjs");',
    '// execSync("node scripts/h.mjs");',
  ]) assert.deepEqual(subprocessScripts(CP + body, files), [], body);
});

test('a helper that is not .mjs joins the protected set, as a literal or split across literals', () => {
  const names = ['scripts/a.js', 'scripts/b.cjs', 'scripts/c.sh', 'scripts/d.ps1', 'scripts/e.py'];
  const files = new Set([...names, 'scripts/data.json']);
  for (const n of names) assert.deepEqual(subprocessScripts(`${CP}run("${n}");`, files), [n], n);
  assert.deepEqual(subprocessScripts(`${CP}run(join(root, "scripts", "c.sh"));`, files), ['scripts/c.sh']);
  assert.deepEqual(subprocessScripts(`${CP}run("scripts/data.json");`, files), [], 'data is not a helper');
  const odd = new Set(['scripts/check+gate@2.mjs']);
  for (const body of ['run("scripts/check+gate@2.mjs");', 'execSync("node scripts/check+gate@2.mjs");']) {
    assert.deepEqual(subprocessScripts(CP + body, odd), [...odd], body);
  }
  const c = closureOf({ 'scripts/g.mjs': `${CP}execSync("bash scripts/c.sh");`, 'scripts/c.sh': 'node scripts/never-parsed.mjs\n' });
  assert.deepEqual(c.helpers, ['scripts/c.sh']);
});

test('embedded: false reads whole literals only (the gate-scope walk)', () => {
  const files = new Set(['scripts/h.mjs']);
  assert.deepEqual(subprocessScripts(`${CP}execSync("node scripts/h.mjs");`, files, { embedded: false }), []);
  assert.deepEqual(subprocessScripts(`${CP}run("scripts/h.mjs");`, files, { embedded: false }), ['scripts/h.mjs']);
});

test('a shell helper protects the scripts its lines name, not the ones it comments on', () => {
  const c = closureOf({
    'scripts/g.mjs': `${CP}execSync("bash scripts/c.sh");`,
    'scripts/c.sh': '#!/bin/sh\n# node scripts/commented.mjs\nnode --no-warnings scripts/h.mjs\n',
    'scripts/h.mjs': 'export const h = 1;\n',
    'scripts/commented.mjs': 'export const c = 1;\n',
  });
  assert.deepEqual(c.helpers, ['scripts/c.sh', 'scripts/h.mjs']);
});

test('a helper passed to a local wrapper that spawns joins the protected set, one import away only', () => {
  const sources = (wrapperLoad) => ({
    'scripts/g.mjs': 'import { run } from "./lib/runner.mjs";\nrun("scripts/h.mjs");\n',
    'scripts/lib/runner.mjs': `${wrapperLoad}\nexport const run = (p) => p;\n`,
    'scripts/lib/child-process.mjs': 'import cp from "node:child_process";\nexport default cp;\n',
    'scripts/h.mjs': 'export const h = 1;\n',
  });
  for (const load of ['import cp from "node:child_process";', 'import cp from "./child-process.mjs";']) {
    assert.deepEqual(closureOf(sources(load)).helpers, ['scripts/h.mjs'], load);
  }
  assert.deepEqual(closureOf(sources('')).helpers, [], 'an import of a module that spawns nothing is not a wrapper');
  const twoAway = { ...sources(''), 'scripts/lib/runner.mjs': 'export { run } from "./deeper.mjs";\n', 'scripts/lib/deeper.mjs': 'import cp from "node:child_process";\nexport const run = cp.spawn;\n' };
  assert.deepEqual(closureOf(twoAway).helpers, [], 'the residual the module doc names');
});
