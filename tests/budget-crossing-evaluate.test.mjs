import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { evaluate, exitCodeFor, fleetFindings, candidates, censusFor } from '../scripts/lib/budget-crossing/evaluate.mjs';
import { defaultRunGit } from '../scripts/lib/budget-crossing/git.mjs';
import { CheckOutputSchema } from '../scripts/lib/fleet/checks.mjs';
import { makeRepo, lines, CONFIG, repoTemplate } from './helpers/budget-crossing-repo.mjs';
import { gitFixtureEnv } from './helpers/fixtures.mjs';

const repos = [];
after(() => { for (const r of repos) r.cleanup(); });

const FILE_POLICY = {
  budgets: [{ id: 'file-size', file: 'baseline.json', ceilings: '/files', unit: 'lines', members: { kind: 'path' } }],
};
const DOMAIN_POLICY = (extra = {}) => ({
  budgets: [{
    id: 'domains', file: 'budgets.json', ceilings: '/budgets', unit: 'lines',
    members: { kind: 'globs', globs: { shared: ['src/shared/**'], other: ['src/other/**'], ...extra } },
  }],
});

/** main: config + a baseline; first raise of `big.mjs` lands on 2026-11-10. Returns the repo on a branch `pr`. */
const fileTemplate = repoTemplate((r) => {
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.write('big.mjs', lines(1099));
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.write('big.mjs', lines(1199));
  r.commit('first raise', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
});
function fileRepo() {
  const r = fileTemplate();
  repos.push(r);
  return r;
}

function raiseAgain(r, date, message = 'second raise') {
  r.write('baseline.json', { files: { 'big.mjs': 1300 } });
  r.write('big.mjs', lines(1299));
  return r.commit(message, date);
}

// The present is injected: the evaluation date is capped at it, and fixtures are dated around late 2026.
const NOW = () => Date.parse('2027-01-01T00:00:00Z');
const judge = (r, extra = {}) => evaluate({ run: r.run, base: 'main', head: 'HEAD', now: NOW, ...extra });
const only = (rep) => { assert.equal(rep.global, null, JSON.stringify(rep.global)); assert.equal(rep.results.length, 1); return rep.results[0]; };

test('a first raise (no earlier raise of the key) passes', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('raise', '2026-12-01T12:00:00Z');
  // The seed itself created the key: that IS a raise event, 61 days earlier.
  const v = only(judge(r));
  assert.equal(v.verdict, 'first');
});

test('second raise at day 29 is refused; at day 30 it is a first crossing again', () => {
  const r = fileRepo();
  raiseAgain(r, '2026-12-09T12:00:00Z');
  const v = only(judge(r));
  assert.equal(v.verdict, 'refused');
  assert.match(v.reason, /fix it structurally first/);
  assert.match(v.reason, /Budgets-override: file-size\/big\.mjs second crossing:/);
  const r2 = fileRepo();
  raiseAgain(r2, '2026-12-10T12:00:00Z');
  assert.equal(only(judge(r2)).verdict, 'first');
});

test('a gap below zero (evaluation date before the earlier raise) counts as inside the window', () => {
  const r = fileRepo();
  raiseAgain(r, '2026-12-01T12:00:00Z');
  assert.equal(only(judge(r, { asOf: '2026-11-01T00:00:00Z' })).verdict, 'refused');
});

test('asOf is the later of head and destination tip, never the clock', () => {
  const r = fileRepo();
  raiseAgain(r, '2026-11-20T12:00:00Z');
  const rep = judge(r);
  assert.equal(Date.parse(rep.asOf), Date.parse('2026-11-20T12:00:00Z'));
});

test('override with a reason passes as a declared override; empty reason, another key, or ambiguity does not', () => {
  const ok = fileRepo();
  raiseAgain(ok, '2026-11-20T12:00:00Z', 'raise\n\nBudgets-override: big.mjs second crossing: approved by Louis for the split PR');
  const v = only(judge(ok));
  assert.equal(v.verdict, 'override');
  assert.match(v.overrideLine, /^Budgets-override: big\.mjs second crossing: approved/);
  const empty = fileRepo();
  raiseAgain(empty, '2026-11-20T12:00:00Z', 'raise\n\nBudgets-override: big.mjs second crossing:');
  assert.equal(only(judge(empty)).verdict, 'refused');
  const other = fileRepo();
  raiseAgain(other, '2026-11-20T12:00:00Z', 'raise\n\nBudgets-override: small.mjs second crossing: wrong key');
  assert.equal(only(judge(other)).verdict, 'refused');
});

test('the PR body is evidence too, and its absence only removes evidence', () => {
  const r = fileRepo();
  raiseAgain(r, '2026-11-20T12:00:00Z');
  assert.equal(only(judge(r, { prBody: 'Budgets-override: file-size/big.mjs second crossing: Louis' })).verdict, 'override');
  assert.equal(only(judge(r, { prBody: '' })).verdict, 'refused');
});

test('a branch cut BEFORE the first raise is judged against the advanced destination', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('baseline.json', { files: { 'big.mjs': 1250 } });
  r.commit('pr raise', '2026-11-15T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('landed raise', '2026-11-12T12:00:00Z');
  r.git(['checkout', '-q', 'pr']);
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('a branch behind main is never blamed for raises main made after it was cut (stale base, fresh base, or merge commit)', () => {
  // wine-cellar-app's own checker diffed a stale PR base.sha against the CI merge tree and blamed a docs-only PR for a
  // raise another PR had landed. This gate diffs merge-base(base, head) -> head, so whichever base CI passes, main's
  // later raises are history, never this change.
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  const staleBase = r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('README.md', 'docs only\n');
  const prHead = r.commit('docs only', '2026-11-05T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('landed raise 1', '2026-11-10T12:00:00Z');
  r.write('baseline.json', { files: { 'big.mjs': 1300 } });
  const mainTip = r.commit('landed raise 2 (a second crossing, on main)', '2026-11-20T12:00:00Z');
  // The CI merge commit: main's tip merged with the PR head (first parent = main).
  r.git(['merge', '-q', '--no-ff', '-m', 'merge pr', prHead], { GIT_COMMITTER_DATE: '2026-11-21T12:00:00Z', GIT_AUTHOR_DATE: '2026-11-21T12:00:00Z' });
  const merge = r.git(['rev-parse', 'HEAD']);
  for (const [base, head, label] of [[staleBase, prHead, 'stale base.sha'], [mainTip, prHead, 'fresh base'], [`${merge}^1`, merge, 'merge commit']]) {
    const rep = evaluate({ run: r.run, base, head, now: NOW });
    assert.equal(rep.global, null, label);
    assert.deepEqual(rep.results, [], `${label}: ${JSON.stringify(rep.results)}`);
    assert.equal(exitCodeFor(rep), 0, label);
  }
  // Negative control, and the reason every caller passes the PR's OWN head: a stale base against the CI merge commit
  // is WCA's shape exactly, and main's raise lands on this docs-only change.
  const wrong = evaluate({ run: r.run, base: staleBase, head: merge, now: NOW });
  assert.deepEqual(wrong.results.map((x) => x.name), ['file-size/big.mjs']);
});

test('a PR re-raising a ceiling to the value main already reached is no raise: main\'s raise is history', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('pr raise to 1200', '2026-11-12T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('main raise to 1200', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', 'pr']);
  assert.deepEqual(judge(r).results, []);
  // Above main's value it is still this change's raise, and a second crossing.
  r.write('baseline.json', { files: { 'big.mjs': 1250 } });
  r.commit('pr raise to 1250', '2026-11-13T12:00:00Z');
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('CI passes the PR head, never the merge commit, beside pull_request.base.sha', () => {
  // The safe shape above holds only while --head is the PR's own head; github.sha (the merge commit) with a stale
  // base.sha would blame a PR for main's later raises. Read from the step that runs the tool, not the whole file.
  const wf = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', '.github', 'workflows', f), 'utf8');
  for (const [file, tool] of [['static-gates.yml', 'node scripts/budget-crossing-gate.mjs'], ['full-suite.yml', 'scripts/gate-provenance.mjs']]) {
    const steps = wf(file).split(/\n\s+- (?=name:|uses:|run:)/);
    const step = steps.find((s) => s.split('\n').some((l) => !l.trim().startsWith('#') && l.includes(tool)));
    assert.ok(step, `${file}: a step runs ${tool}`);
    assert.match(step, /\n\s+HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/, `${file}: HEAD_SHA is the PR head`);
    assert.match(step, /^(?!\s*#).*--head "\$HEAD_SHA"/m, `${file}: --head is HEAD_SHA`);
  }
});

const domainTemplate = repoTemplate((r) => {
  r.write(CONFIG, DOMAIN_POLICY());
  r.write('budgets.json', { budgets: { shared: 500, other: 500 } });
  r.write('src/shared/a.mjs', lines(300, 'a'));
  r.write('src/other/x.mjs', lines(100, 'x'));
  r.write('src/other/y.css', lines(200, 'y'));
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('budgets.json', { budgets: { shared: 600, other: 500 } });
  r.commit('first raise of shared', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
});
function domainRepo() {
  const r = domainTemplate();
  repos.push(r);
  return r;
}

test('a net-neutral move needs no evidence: destination +100, source -100', () => {
  const r = domainRepo();
  r.move('src/other/x.mjs', 'src/shared/x.mjs');
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('move x into shared', '2026-11-20T12:00:00Z');
  const v = only(judge(r));
  assert.equal(v.verdict, 'move', v.reason);
  assert.match(v.reason, /src\/other\/x\.mjs -101/);
});

test('a move that hides new code is refused: destination +100, source -60', () => {
  const r = domainRepo();
  r.write('src/other/x.mjs', lines(40, 'x'));
  r.write('src/shared/b.mjs', lines(99, 'b'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('move part of x and add code', '2026-11-20T12:00:00Z');
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('a source of another kind does not count as moved code', () => {
  const r = domainRepo();
  r.remove('src/other/y.css');
  r.write('src/shared/b.mjs', lines(150, 'b'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('delete css, add js', '2026-11-20T12:00:00Z');
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('one shrink cannot cover two raised keys', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, DOMAIN_POLICY({ third: ['src/third/**'] }));
  r.write('budgets.json', { budgets: { shared: 500, other: 500, third: 500 } });
  r.write('src/other/x.mjs', lines(100, 'x'));
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('budgets.json', { budgets: { shared: 600, other: 500, third: 600 } });
  r.commit('first raises', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.remove('src/other/x.mjs');
  r.write('src/shared/a.mjs', lines(100, 'a'));
  r.write('src/third/t.mjs', lines(100, 't'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500, third: 700 } });
  r.commit('two raises, one source', '2026-11-20T12:00:00Z');
  const rep = judge(r);
  const verdicts = Object.fromEntries(rep.results.map((x) => [x.key, x.verdict]));
  assert.deepEqual(verdicts, { shared: 'move', third: 'refused' });
});

test('census: measured block passes; wrong size or unfilled purpose is refused', () => {
  const r = domainRepo();
  r.write('src/shared/b.mjs', `import './a.mjs';\nimport './missing.mjs';\n${lines(50, 'b')}`);
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('grow shared', '2026-11-20T12:00:00Z');
  const block = censusFor({ run: r.run, head: 'HEAD', name: 'shared' });
  assert.equal(block.ok, true, block.reason);
  assert.match(block.text, /^Budget-census: domains\/shared$/m);
  assert.match(block.text, /- src\/shared\/a\.mjs \| 301 \| importers: 1 \| unresolved: 0 \| purpose: \?/);
  assert.match(block.text, /- src\/shared\/b\.mjs \| 53 \| importers: 0 \| unresolved: 1 \| purpose: \?/);
  assert.equal(only(judge(r, { prBody: block.text })).verdict, 'refused');
  const filled = block.text.replaceAll('purpose: ?', 'purpose: shared storage helpers');
  assert.equal(only(judge(r, { prBody: filled })).verdict, 'census');
  const wrong = filled.replace('| 301 |', '| 250 |');
  const v = only(judge(r, { prBody: wrong }));
  assert.equal(v.verdict, 'refused');
  assert.match(v.reason, /size 250, measured 301/);
});

test('split: a file moved out of K into a new budgeted key declared in the same PR', () => {
  const r = domainRepo();
  r.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/shared-ui/**'] }));
  r.move('src/shared/a.mjs', 'src/shared-ui/a.mjs');
  r.write('src/shared/c.mjs', lines(400, 'c'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500, 'shared-ui': 400 } });
  r.commit('split shared', '2026-11-20T12:00:00Z');
  const rep = judge(r);
  const shared = rep.results.find((x) => x.key === 'shared');
  assert.equal(shared.verdict, 'split', shared.reason);
});

test('split: overlapping globs or a cosmetic new key with nothing moved is no split', () => {
  const overlap = domainRepo();
  overlap.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/**/a.mjs'] }));
  overlap.write('src/shared/c.mjs', lines(200, 'c'));
  overlap.write('budgets.json', { budgets: { shared: 700, other: 500, 'shared-ui': 400 } });
  overlap.commit('cosmetic', '2026-11-20T12:00:00Z');
  assert.equal(judge(overlap).results.find((x) => x.key === 'shared').verdict, 'refused');
  const cosmetic = domainRepo();
  cosmetic.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/shared-ui/**'] }));
  cosmetic.write('src/shared/c.mjs', lines(200, 'c'));
  cosmetic.write('budgets.json', { budgets: { shared: 700, other: 500, 'shared-ui': 400 } });
  cosmetic.commit('cosmetic', '2026-11-20T12:00:00Z');
  assert.equal(judge(cosmetic).results.find((x) => x.key === 'shared').verdict, 'refused');
});

test('a split into a key with no ceiling in the head baseline is no split', () => {
  const r = domainRepo();
  r.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/shared-ui/**'] }));
  r.move('src/shared/a.mjs', 'src/shared-ui/a.mjs');
  r.write('src/shared/c.mjs', lines(400, 'c'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('unbudgeted split', '2026-11-20T12:00:00Z');
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('a renamed key inherits its history', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.write('big.mjs', lines(1099));
  r.commit('seed', '2026-09-01T12:00:00Z');
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('first raise', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.move('big.mjs', 'huge.mjs');
  r.write('baseline.json', { files: { 'huge.mjs': 1300 } });
  r.commit('rename and raise', '2026-11-20T12:00:00Z');
  const v = only(judge(r));
  assert.equal(v.inheritedFrom, 'big.mjs');
  assert.equal(v.verdict, 'refused');
});

test('policy is read at the destination: deleting the config in the PR does not switch the rule off', () => {
  const r = fileRepo();
  r.remove(CONFIG);
  raiseAgain(r, '2026-11-20T12:00:00Z');
  const rep = judge(r);
  assert.equal(rep.policy, 'base');
  assert.equal(only(rep).verdict, 'refused');
});

test('the adopting PR (config only at head) is judged by the head config and can pass', () => {
  const r = makeRepo(); repos.push(r);
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write(CONFIG, FILE_POLICY);
  r.commit('adopt', '2026-11-20T12:00:00Z');
  const rep = judge(r);
  assert.equal(rep.policy, 'adopting');
  assert.equal(exitCodeFor(rep, { requireConfig: true }), 0);
});

test('no config anywhere: exit 3 (NOT ADOPTED, never the measured-pass 0), or 2 with --require-config', () => {
  const r = makeRepo(); repos.push(r);
  r.write('a.txt', 'a');
  r.commit('seed', '2026-10-01T12:00:00Z');
  const rep = judge(r);
  assert.equal(rep.policy, 'none');
  assert.equal(exitCodeFor(rep), 3);
  assert.equal(exitCodeFor(rep, { requireConfig: true }), 2);
  assert.equal(fleetFindings(rep).findings[0].level, 'info');
  assert.match(fleetFindings(rep).findings[0].message, /NOT ADOPTED/);
  assert.equal(fleetFindings(rep, { requireConfig: true }).findings[0].level, 'block');
});

test('a shallow clone is unmeasured, never a first crossing', () => {
  const r = fileRepo();
  raiseAgain(r, '2026-11-20T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.git(['merge', '-q', '--ff-only', 'pr']);
  const shallow = fs.mkdtempSync(path.join(path.dirname(r.dir), 'bc-shallow-'));
  const res = spawnSync('git', ['clone', '-q', '--depth', '1', `file://${r.dir.replaceAll('\\', '/')}`, shallow], { env: gitFixtureEnv() });
  assert.equal(res.status, 0, String(res.stderr));
  const rep = evaluate({ run: defaultRunGit(shallow), base: 'HEAD', head: 'HEAD' });
  assert.equal(rep.global?.verdict, 'unmeasured');
  assert.match(rep.global.reason, /shallow/);
  assert.equal(exitCodeFor(rep), 2);
  fs.rmSync(shallow, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

test('an unresolvable revision is unmeasured (exit 2)', () => {
  const r = fileRepo();
  const rep = evaluate({ run: r.run, base: 'no-such-branch', head: 'HEAD' });
  assert.equal(rep.global.verdict, 'unmeasured');
  assert.equal(exitCodeFor(rep), 2);
});

test('the time limit yields unmeasured, never a pass', () => {
  const r = fileRepo();
  r.write(CONFIG, { ...FILE_POLICY, timeLimitMs: 1 });
  r.git(['checkout', '-q', 'main']);
  r.commit('tighten', '2026-11-11T12:00:00Z');
  r.git(['checkout', '-q', 'pr']);
  r.git(['rebase', '-q', 'main']);
  raiseAgain(r, '2026-11-20T12:00:00Z');
  let t = 0;
  const rep = judge(r, { clock: () => (t += 10) });
  assert.equal(rep.global?.verdict, 'unmeasured');
  assert.match(rep.global.reason, /time limit/);
});

test('fleet findings follow the outcome table and satisfy the fleet check contract', () => {
  const refused = fileRepo();
  raiseAgain(refused, '2026-11-20T12:00:00Z');
  const out = fleetFindings(judge(refused));
  assert.equal(CheckOutputSchema.safeParse(out).success, true);
  assert.equal(out.findings[0].level, 'block');
  const over = fileRepo();
  raiseAgain(over, '2026-11-20T12:00:00Z', 'r\n\nBudgets-override: big.mjs second crossing: Louis');
  const f = fleetFindings(judge(over)).findings[0];
  assert.equal(f.level, 'warn');
  assert.match(f.evidence, /^Budgets-override:/);
});

test('candidates lists raises and near-ceiling keys without judging evidence', () => {
  const r = domainRepo();
  r.write('src/shared/b.mjs', lines(330, 'b'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('grow', '2026-11-20T12:00:00Z');
  const c = candidates({ run: r.run, base: 'main', head: 'HEAD', paths: ['src/shared/new.mjs'] });
  assert.equal(c.ok, true, c.reason);
  assert.deepEqual(c.raised.map((x) => [x.name, x.secondCrossing]), [['domains/shared', true]]);
  assert.equal(c.nearCeiling[0].name, 'domains/shared');
  assert.ok(c.nearCeiling[0].pct >= 90);
});

test('a head commit dated in the future is capped at the present: it cannot stretch the gap', () => {
  const r = fileRepo();
  raiseAgain(r, '2027-06-01T12:00:00Z');
  const rep = judge(r, { now: () => Date.parse('2026-11-20T12:00:00Z') });
  assert.equal(Date.parse(rep.asOf), Date.parse('2026-11-20T12:00:00Z'));
  assert.equal(only(rep).verdict, 'refused');
});

test('a key named like an Object.prototype member is history like any other key', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, FILE_POLICY);
  r.write('baseline.json', { files: { constructor: 10 } });
  r.commit('seed', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('baseline.json', { files: { constructor: 20 } });
  r.commit('raise', '2026-11-20T12:00:00Z');
  assert.equal(only(judge(r)).verdict, 'refused');
});

test('one deletion cannot pay for a lines raise and a chars raise both', () => {
  const r = makeRepo(); repos.push(r);
  r.write(CONFIG, { budgets: [
    { id: 'l', file: 'l.json', ceilings: '/m', unit: 'lines', members: { kind: 'globs', globs: { a: ['src/a/**'] } } },
    { id: 'c', file: 'c.json', ceilings: '/m', unit: 'chars', members: { kind: 'globs', globs: { b: ['src/b/**'] } } },
  ] });
  r.write('l.json', { m: { a: 100 } });
  r.write('c.json', { m: { b: 100 } });
  r.write('src/other/x.mjs', lines(100, 'x'));
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('l.json', { m: { a: 200 } });
  r.write('c.json', { m: { b: 200 } });
  r.commit('first raises', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.remove('src/other/x.mjs');
  r.write('src/a/n.mjs', lines(100, 'x'));
  r.write('src/b/m.mjs', lines(10, 'y'));
  r.write('l.json', { m: { a: 300 } });
  r.write('c.json', { m: { b: 3000 } });
  r.commit('two raises, one deletion', '2026-11-20T12:00:00Z');
  const v = Object.fromEntries(judge(r).results.map((x) => [x.name, x.verdict]));
  assert.deepEqual(v, { 'l/a': 'move', 'c/b': 'refused' });
});

test('deleting a configured baseline is unmeasured, not a pass', () => {
  const r = fileRepo();
  r.remove('baseline.json');
  r.commit('drop the ratchet', '2026-11-20T12:00:00Z');
  const v = only(judge(r));
  assert.equal(v.verdict, 'unmeasured');
  assert.match(v.reason, /deleted/);
});

test('a census of a key that holds no files is unmeasured, not a census', () => {
  const r = domainRepo();
  r.remove('src/shared/a.mjs');
  r.write('budgets.json', { budgets: { shared: 700, other: 500 } });
  r.commit('raise an emptied domain', '2026-11-20T12:00:00Z');
  const v = only(judge(r, { prBody: 'Budget-census: shared\n' }));
  assert.equal(v.verdict, 'unmeasured');
});

test('a stale census does not hide a valid split', () => {
  const r = domainRepo();
  r.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/shared-ui/**'] }));
  r.move('src/shared/a.mjs', 'src/shared-ui/a.mjs');
  r.write('src/shared/c.mjs', lines(400, 'c'));
  r.write('budgets.json', { budgets: { shared: 700, other: 500, 'shared-ui': 400 } });
  r.commit('split shared', '2026-11-20T12:00:00Z');
  const rep = judge(r, { prBody: 'Budget-census: shared\n- src/shared/c.mjs | 1 | importers: 0 | unresolved: 0 | purpose: stale' });
  assert.equal(rep.results.find((x) => x.key === 'shared').verdict, 'split');
});

test('TypeScript importers count in a census; require() and comments do not', () => {
  const r = domainRepo();
  r.write('src/feature/use.ts', "import { a } from '../shared/a.mjs';\n");
  r.write('src/feature/old.cjs', "const a = require('../shared/a.mjs');\n");
  r.write('src/feature/note.ts', "// import { a } from '../shared/a.mjs';\n");
  r.write('src/shared/legacy.cjs', 'module.exports = 1;\n');
  r.commit('importers', '2026-11-20T12:00:00Z');
  const block = censusFor({ run: r.run, head: 'HEAD', name: 'shared' });
  assert.match(block.text, /- src\/shared\/a\.mjs \| 301 \| importers: 1 \|/);
  assert.match(block.text, /- src\/shared\/legacy\.cjs \| 2 \| importers: unmeasured \| unresolved: n\/a \|/);
});

test('an emptied domain with an empty census still passes on a valid split', () => {
  const r = domainRepo();
  r.write(CONFIG, DOMAIN_POLICY({ 'shared-ui': ['src/shared-ui/**'] }));
  r.move('src/shared/a.mjs', 'src/shared-ui/a.mjs');
  r.write('budgets.json', { budgets: { shared: 700, other: 500, 'shared-ui': 400 } });
  r.commit('split everything out', '2026-11-20T12:00:00Z');
  const rep = judge(r, { prBody: 'Budget-census: shared\n' });
  assert.equal(rep.results.find((x) => x.key === 'shared').verdict, 'split');
});
