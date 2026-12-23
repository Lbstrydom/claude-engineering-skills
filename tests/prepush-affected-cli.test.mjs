/**
 * @fileoverview scripts/prepush-affected-tests.mjs end to end (Tier 3: the consumer sync seam - it ships to repos nobody
 * here can observe). A throwaway consumer with a FAKE vitest (tests/helpers/fake-vitest.mjs) records every invocation,
 * so each case observes WHICH tests ran, not the spelling of a branch.
 *
 * POSITIVE CONTROLS (docs/plans/prepush-affected-tests.md section 9):
 *   A. affected mode runs exactly the affected test file, and no full run;
 *   B. a selector that fails in any way runs the FULL suite and says so; never nothing.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeConsumer } from './helpers/fake-vitest.mjs';

const CLI = fileURLToPath(new URL('../scripts/prepush-affected-tests.mjs', import.meta.url));
const SUMMARY = /prepush-tests\/v1 mode=(\S+) reason=(\S+) selected=(\S+) verdict=(\S+) target=(\S+) head=(\S+)/;

function run(fx, envOver = {}, args = []) {
  const env = { ...process.env, ...fx.pushEnv(envOver), PREPUSH_TESTS_FULL: envOver.PREPUSH_TESTS_FULL ?? '' };
  for (const [k, v] of Object.entries(envOver)) if (v === undefined) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: fx.repo, env, encoding: 'utf8', timeout: 120_000 });
  const m = SUMMARY.exec(r.stderr);
  return { ...r, s: m ? { mode: m[1], reason: m[2], selected: m[3], verdict: m[4], target: m[5], head: m[6] } : null };
}
const runs = (fx) => fx.calls().filter((a) => a[0] === 'run');
const lists = (fx) => fx.calls().filter((a) => a[0] === 'list');
const isFullRun = (argv) => argv.at(-1) === 'tests' && !argv.some((a) => a.endsWith('.test.mjs'));

function withFx(opts, body) {
  const fx = makeConsumer(opts);
  try { return body(fx); } finally { fx.dispose(); }
}

describe('positive control A - affected mode runs the affected test', () => {
  it('a change to src/a.mjs runs exactly tests/a.test.mjs, selected by vitest list --changed from the push base', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.s, { mode: 'affected', reason: '-', selected: '1', verdict: 'pass', target: 'head', head: fx.headSha.slice(0, 8) });
    const [l] = lists(fx);
    assert.deepEqual(l.slice(0, 4), ['list', '--changed', fx.baseSha, '--filesOnly']);
    const rr = runs(fx);
    assert.equal(rr.length, 1);
    assert.deepEqual(rr[0].filter((a) => !a.startsWith('-')), ['run', 'tests/a.test.mjs']);
  }));

  it('RED: a selected file that did not execute fails, never passes', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/b.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.s.verdict, 'fail');
    assert.equal(r.s.reason, 'no-tests-executed');
  }));
});

describe('positive control B - selector failure falls back to the FULL suite', () => {
  for (const [name, list] of [
    ['the selector exits non-zero', { exit: 1, files: [] }],
    ['the selector writes unparseable JSON', { raw: 'not json' }],
    ['the selector writes no file', { noFile: true }],
    ['the selector lists a file outside the repo', { raw: JSON.stringify([{ file: path.resolve('/elsewhere/x.test.mjs') }]) }],
  ]) {
    it(`${name}: full run, reason selector-failed`, () => withFx({}, (fx) => {
      fx.setScript({ list, run: { files: ['tests/a.test.mjs', 'tests/b.test.mjs'] } });
      const r = run(fx);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.s.mode, 'full');
      assert.equal(r.s.reason, 'selector-failed');
      const rr = runs(fx);
      assert.equal(rr.length, 1, 'exactly one test run, and it is the full one');
      assert.ok(isFullRun(rr[0]), JSON.stringify(rr[0]));
      assert.match(r.stderr, /FULL suite \(selector-failed/);
    }));
  }

  it('0 files selected for a code change: full, reason nothing-selected', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: [] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.reason, 'nothing-selected');
    assert.ok(isFullRun(runs(fx)[0]));
  }));
});

describe('fail-closed rows observed end to end', () => {
  const fullCase = (name, opts, envOver, reason) => it(`${name} -> full (${reason})`, () => withFx(opts, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs', 'tests/b.test.mjs'] } });
    const r = run(fx, typeof envOver === 'function' ? envOver(fx) : envOver);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.s.mode, 'full');
    assert.equal(r.s.reason, reason);
    assert.equal(lists(fx).length, 0, 'the selector must not run for a full decision');
    assert.ok(isFullRun(runs(fx)[0]));
  }));
  fullCase('a push to main', {}, { AUDIT_PUSH_REMOTE_REF: 'refs/heads/main' }, 'pushes-default-branch');
  fullCase('an older hook (no target ref)', {}, { AUDIT_PUSH_REMOTE_REF: undefined }, 'unknown-target-ref');
  fullCase('a tag push', {}, { AUDIT_PUSH_REMOTE_REF: 'refs/tags/v1' }, 'unknown-target-ref');
  fullCase('two published refs', {}, { AUDIT_PUSH_PUBLISHED_REFS: '2' }, 'ref-count-not-one');
  fullCase('no ref count', {}, { AUDIT_PUSH_PUBLISHED_REFS: undefined }, 'ref-count-not-one');
  fullCase('no push range', {}, { AUDIT_PUSH_RANGE_BASE: undefined }, 'no-push-range');
  fullCase('PREPUSH_TESTS_FULL=1', {}, { PREPUSH_TESTS_FULL: '1' }, 'forced-full');
  fullCase('ciSameHost false', { config: { version: 1, ciSameHost: false, filters: ['tests'] } }, {}, 'not-declared-same-host');
  fullCase('a forceFullOn path changed', { files: { 'package.json': '{"name":"fx","version":"1.0.1","private":true}\n' } }, {}, 'force-full-path');
  fullCase('a source file deleted', { files: { 'src/b.mjs': null } }, {}, 'deleted-code');
  fullCase('a source file renamed (D + A under --no-renames)', { files: { 'src/b.mjs': null, 'src/c.mjs': 'export const b = 1;\n' } }, {}, 'deleted-code');
  fullCase('pushed head is not the checkout', {}, (fx) => ({ AUDIT_PUSH_RANGE_HEAD: fx.baseSha }), 'head-not-checked-out');

  it('a dirty tree -> full (dirty-worktree), and target=checkout', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    fx.write('scratch.txt', 'untracked\n');
    const r = run(fx);
    assert.equal(r.s.reason, 'dirty-worktree');
    assert.equal(r.s.target, 'checkout');
  }));
});

describe('checkout integrity after each step that can write', () => {
  const lintPkg = { name: 'fx', version: '1.0.0', private: true, scripts: { lint: 'node lint.mjs' } };
  const dirtyLint = { 'lint.mjs': "import fs from 'node:fs'; fs.writeFileSync('generated.txt', 'x');\n" };
  it('a docs-only push whose lint dirties the tree runs full, never nothing', () => withFx({ packageJson: lintPkg, extra: dirtyLint,
    config: { version: 1, ciSameHost: true, filters: ['tests'], lintScript: 'lint' }, files: { 'docs/guide.md': '# x\n' } }, (fx) => {
    fx.setScript({ run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.deepEqual([r.s.mode, r.s.reason], ['full', 'lint-dirtied-tree']);
  }));
  it('a selector that writes into the checkout sends the run to full (selector-dirtied-tree)', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'], touch: 'selector-wrote.txt' }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.deepEqual([r.s.mode, r.s.reason, r.s.target], ['full', 'selector-dirtied-tree', 'checkout']);
  }));
  it('a run that rewrites a TRACKED file fails (run-modified-checkout), even with every test green', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { touch: 'src/b.mjs' } });
    const r = run(fx);
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual([r.s.verdict, r.s.reason, r.s.target], ['fail', 'run-modified-checkout', 'checkout']);
  }));
  it('a run that only leaves an untracked file still passes, labelled target=checkout', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { touch: 'coverage-leftover.txt' } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.s.verdict, r.s.target], ['pass', 'checkout']);
  }));
  it('an extra executed file (vitest substring filter) is not a failure', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs', 'tests/b.test.mjs'] } });
    assert.equal(run(fx).status, 0);
  }));
});

describe('budget (wine: the shared host must not run an unbounded suite)', () => {
  it('expiry kills the whole tree, reports partial or unmeasured, never pass, and exits 0', () => withFx({ config: { version: 1, ciSameHost: true, filters: ['tests'], budgetSeconds: 10 } }, (fx) => {
    const marker = path.join(path.dirname(fx.repo), 'grandchild-alive.txt');
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { sleepMs: 120000, grandchildMarker: marker, grandchildAfterMs: 15000 } });
    const t0 = Date.now();
    const r = run(fx);
    const ranFor = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(ranFor < 60000, 'the run was not stopped at the budget (' + ranFor + 'ms)');
    assert.deepEqual([r.s.verdict, r.s.reason], ['unmeasured', 'budget-exceeded']);
    assert.match(r.stderr, /NOT RUN LOCALLY \(budget\)/);
    assert.ok(fs.existsSync(marker + '.started'), 'vacuous-pass guard: the worker never started, so the kill was not exercised');
    const until = t0 + 20000;
    while (Date.now() < until) { /* past the worker's write time */ }
    assert.equal(fs.existsSync(marker), false, `a vitest worker survived the budget kill\n${r.stderr}`);
  }));
  it('without a budget the same slow run completes (control for the case above)', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { sleepMs: 3000 } });
    const r = run(fx);
    assert.equal(r.s.verdict, 'pass', r.stderr);
  }));
});

describe('audit round 2', () => {
  it('a deliberately dirty checkout runs full and passes: the run is not blamed for edits it already had', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    fx.write('src/b.mjs', 'export const b = 99;\n');
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.s.mode, r.s.reason, r.s.verdict, r.s.target], ['full', 'dirty-worktree', 'pass', 'checkout']);
  }));
  it('a run that edits an ALREADY modified tracked file still fails', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'], touch: 'src/b.mjs' } });
    fx.write('src/b.mjs', 'export const b = 99;\n');
    const r = run(fx);
    assert.deepEqual([r.s.verdict, r.s.reason], ['fail', 'run-modified-checkout']);
  }));
  it('the budget does not cut a run with no declared same-host CI (ciSameHost false)', () => withFx({ config: { version: 1, ciSameHost: false, filters: ['tests'], budgetSeconds: 1 } }, (fx) => {
    fx.setScript({ run: { sleepMs: 4000, files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.deepEqual([r.s.mode, r.s.verdict], ['full', 'pass']);
  }));
  it('a hung selector is cut by the budget: unmeasured, exit 0, never pass', () => withFx({ config: { version: 1, ciSameHost: true, filters: ['tests'], budgetSeconds: 3 } }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'], hangMs: 60000 } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.s.verdict, r.s.reason], ['unmeasured', 'budget-exceeded']);
    assert.equal(runs(fx).length, 0);
  }));
});

describe('audit round 3', () => {
  it('a lint the budget cuts FAILS the push: CI backs up tests, not lint', () => withFx({ packageJson: { name: 'fx', version: '1.0.0', private: true, scripts: { lint: 'node lint.mjs' } },
    extra: { 'lint.mjs': 'setTimeout(() => {}, 60000);\n' }, config: { version: 1, ciSameHost: true, filters: ['tests'], lintScript: 'lint', budgetSeconds: 3 } }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual([r.s.verdict, r.s.reason], ['fail', 'budget-exceeded']);
    assert.equal(fx.calls().length, 0);
  }));
  it('--dry-run --json still prints its envelope when the budget cuts selection', () => withFx({ config: { version: 1, ciSameHost: true, filters: ['tests'], budgetSeconds: 3 } }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'], hangMs: 60000 } });
    const r = run(fx, {}, ['--dry-run', '--json']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).reason, 'budget-exceeded');
  }));
});

describe('audit round 5 - the exported entry point', () => {
  it('runs children in repoRoot with the env it was GIVEN, from any cwd, never moving the process cwd', async () => {
    const { runPrepushAffected } = await import('../scripts/prepush-affected-tests.mjs');
    const fx = makeConsumer();
    try {
      fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
      const before = process.cwd();
      assert.equal(process.env.FAKE_VITEST_SCRIPT, undefined, 'precondition: the fake script path is only in the passed env');
      const code = await runPrepushAffected({ repoRoot: fx.repo, env: { ...process.env, ...fx.pushEnv(), PREPUSH_TESTS_FULL: '' } });
      assert.equal(code, 0);
      assert.equal(process.cwd(), before);
      assert.deepEqual(runs(fx)[0].filter((a) => !a.startsWith('-')), ['run', 'tests/a.test.mjs']);
    } finally { fx.dispose(); }
  });
});

describe('fleet runChild cwd option (used so no caller chdirs the process)', () => {
  it('spawns the child in the given cwd', async () => {
    const { runChild } = await import('../scripts/lib/fleet/lease-spawn.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runchild-cwd-'));
    try {
      const r = await runChild({ cmd: process.execPath, args: ['-e', "require('fs').writeFileSync('here.txt', process.cwd())"], cwd: dir, stdio: 'ignore' });
      assert.equal(r.code, 0);
      assert.equal(fs.realpathSync(fs.readFileSync(path.join(dir, 'here.txt'), 'utf8')), fs.realpathSync(dir));
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('docs-only push - no tests, unmeasured, never pass', () => {
  it('only a markdown file changed: no run, verdict unmeasured, exit 0', () => withFx({ files: { 'docs/guide.md': '# changed\n' } }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.s.mode, 'none');
    assert.equal(r.s.verdict, 'unmeasured');
    assert.equal(fx.calls().length, 0, 'vitest must not be invoked at all');
    assert.match(r.stderr, /NOT RUN \(no code changed\)/);
  }));
  it('a json file is NOT test-inert: it goes to the selector', () => withFx({ files: { 'src/data.json': '{}\n' } }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.mode, 'affected');
  }));
});

describe('test result honesty', () => {
  it('vitest exits 0 but the report says 0 tests ran: exit 1, no-tests-executed', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { total: 0, passed: 0, files: [] } });
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.equal(r.s.reason, 'no-tests-executed');
  }));
  it('vitest exits 0 with no report: exit 1', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { noReport: true } });
    assert.equal(run(fx).status, 1);
  }));
  it('a failing affected test: exit 1, verdict fail', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { exit: 1 } });
    const r = run(fx);
    assert.equal(r.status, 1);
    assert.equal(r.s.verdict, 'fail');
  }));
});

describe('lint', () => {
  const pkg = (lintBody) => ({ name: 'fx', version: '1.0.0', private: true, scripts: { lint: 'node lint.mjs' } });
  it('a failing lint stops before any test', () => withFx({ packageJson: pkg(), extra: { 'lint.mjs': 'process.exit(3);\n' },
    config: { version: 1, ciSameHost: true, filters: ['tests'], lintScript: 'lint' } }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(fx.calls().length, 0);
  }));
  it('lint that dirties the tree turns affected into full (lint-dirtied-tree), target=checkout', () => withFx({ packageJson: pkg(),
    extra: { 'lint.mjs': "import fs from 'node:fs'; fs.writeFileSync('generated.txt', 'x');\n" },
    config: { version: 1, ciSameHost: true, filters: ['tests'], lintScript: 'lint' } }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.mode, 'full', r.stderr);
    assert.equal(r.s.reason, 'lint-dirtied-tree');
    assert.equal(r.s.target, 'checkout');
    assert.equal(lists(fx).length, 0);
  }));
});

describe('declared seeds (wine: alwaysRun contracts + mentionScan for fs-read specs)', () => {
  const extra = {
    'tests/contracts/scan.test.mjs': "// reads AGENTS.md through fs\n",
    'tests/sql.test.mjs': "// fs.readFileSync('db/schema.sql')\n",
    'db/schema.sql': 'create table t (id int);\n',
  };
  const cfg = (o) => ({ version: 1, ciSameHost: true, filters: ['tests'], alwaysRun: ['tests/contracts/**'], ...o });

  it('alwaysRun joins a code-change selection', () => withFx({ extra, config: cfg() }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.s.selected, '2');
    assert.deepEqual(runs(fx)[0].filter((a) => !a.startsWith('-')), ['run', 'tests/a.test.mjs', 'tests/contracts/scan.test.mjs']);
  }));

  it('a docs-only push still runs alwaysRun (mode affected, reason no-code-changed), never nothing', () => withFx({ extra, config: cfg(), files: { 'docs/guide.md': '# x\n' } }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.s.mode, r.s.reason, r.s.selected, r.s.verdict], ['affected', 'no-code-changed', '1', 'pass']);
    assert.equal(lists(fx).length, 0, 'the graph selector has nothing to say about a docs-only push');
  }));

  it('mentionScan selects a test that names a changed non-imported file; the graph selected nothing', () => withFx({ extra,
    config: cfg({ alwaysRun: [], mentionScan: true }), files: { 'db/schema.sql': 'create table t (id bigint);\n' } }, (fx) => {
    fx.setScript({ list: { files: [] } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.s.mode, 'affected');
    assert.deepEqual(runs(fx)[0].filter((a) => !a.startsWith('-')), ['run', 'tests/sql.test.mjs']);
  }));

  it('RED: the same push without mentionScan has nothing selected and runs full', () => withFx({ extra,
    config: cfg({ alwaysRun: [] }), files: { 'db/schema.sql': 'create table t (id bigint);\n' } }, (fx) => {
    fx.setScript({ list: { files: [] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.reason, 'nothing-selected');
  }));

  it('an alwaysRun glob matching only NON-test files is a selector failure: full, never a run that executes nothing (e0f7edb2)', () => withFx({
    extra: { ...extra, 'tests/contracts/fixture.json': '{}\n' }, config: cfg({ alwaysRun: ['tests/contracts/*.json'] }) }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.reason, 'selector-failed');
    assert.match(r.stderr, /alwaysRun matched no tracked test file/);
  }));

  it('one live glob does not hide a dead one: the dead glob is named and the run is full (audit H1/H11)', () => withFx({ extra, config: cfg({ alwaysRun: ['tests/contracts/**', 'tests/security/**'] }) }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.reason, 'selector-failed');
    assert.match(r.stderr, /matched no tracked test file \(tests\/security\/\*\*\)/);
  }));

  it('alwaysRun [dir/**] selects the tests in it and never its fixtures (e0f7edb2)', () => withFx({
    extra: { ...extra, 'tests/contracts/__fixtures__/m.json': '{}\n' }, config: cfg() }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(runs(fx)[0].filter((a) => !a.startsWith('-')), ['run', 'tests/a.test.mjs', 'tests/contracts/scan.test.mjs']);
  }));

  it('an alwaysRun glob that matches nothing is a selector failure: full', () => withFx({ extra, config: cfg({ alwaysRun: ['tests/nope/**'] }) }, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] }, run: { files: ['tests/a.test.mjs'] } });
    const r = run(fx);
    assert.equal(r.s.reason, 'selector-failed');
    assert.match(r.stderr, /alwaysRun matched no tracked test file/);
  }));
});

describe('configuration', () => {
  it('no declaration: exit 2, NOT CONFIGURED, nothing runs', () => withFx({ config: null }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /NOT CONFIGURED/);
    assert.equal(fx.calls().length, 0);
  }));
  it('an invalid declaration: exit 2', () => withFx({ config: { version: 1, ciSameHost: true, vitestArgs: ['--passWithNoTests'] } }, (fx) => {
    const r = run(fx);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /refused/);
  }));
  it('an unsupported runner: exit 2 (no full suite this CLI can run for it)', () => withFx({ config: { version: 1, ciSameHost: true, runner: 'jest' } }, (fx) => {
    assert.equal(run(fx).status, 2);
  }));
  it('--dry-run --json: one envelope on stdout, no lint, no test run', () => withFx({}, (fx) => {
    fx.setScript({ list: { files: ['tests/a.test.mjs'] } });
    const r = run(fx, {}, ['--dry-run', '--json']);
    assert.equal(r.status, 0, r.stderr);
    const env = JSON.parse(r.stdout);
    assert.equal(env.mode, 'affected');
    assert.deepEqual(env.selected, ['tests/a.test.mjs']);
    assert.equal(env.lint, 'not-run (dry-run)');
    assert.equal(runs(fx).length, 0);
  }));
  it('--selfcheck-relocation prints OK', () => {
    const r = spawnSync(process.execPath, [CLI, '--selfcheck-relocation'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'OK');
  });
});
