/**
 * The second-crossing gate's three outcomes kept apart: measured (0 pass / 1 refused), NOT ADOPTED (3) and ADOPTED
 * ELSEWHERE (4), plus a broken declaration (2). Positive control for each, through the CLI a ship runs.
 * Plan: docs/plans/budget-crossing-adopted-elsewhere.md §9.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CheckOutputSchema } from '../scripts/lib/fleet/checks.mjs';
import { evaluate } from '../scripts/lib/budget-crossing/evaluate.mjs';
import { budgetRefusal } from '../scripts/lib/ship-train/commands.mjs';
import { lines, CONFIG, makeRepo } from './helpers/budget-crossing-repo.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'budget-crossing-gate.mjs');
const repos = [];
after(() => { for (const r of repos) r.cleanup(); });
const cli = (cwd, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8' });

const GATE = 'scripts/own-gate.mjs';
const DECL = { name: 'own-budget-gate', by: GATE, reason: 'first-match domains; relocations verified token by token' };
const BUDGETS = { budgets: [{ id: 'file-size', file: 'baseline.json', ceilings: '/files', unit: 'lines', members: { kind: 'path' } }] };

/** main holds `mainFiles` (committed 2026-10-01), then branch `pr` gets `prFiles` (2026-11-20). null removes a file. */
function repo(mainFiles, prFiles = {}) {
  const r = makeRepo('bc-ae-');
  repos.push(r);
  for (const [p, c] of Object.entries(mainFiles)) r.write(p, c);
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  for (const [p, c] of Object.entries(prFiles)) { if (c === null) r.remove(p); else r.write(p, c); }
  r.commit('change', '2026-11-20T12:00:00Z');
  return r;
}
const declared = (decl = DECL, extra = {}) => ({ [CONFIG]: { adoptedElsewhere: decl }, [GATE]: '// gate\n', ...extra });

/** A repo whose main already raised big.mjs once in the window, so a PR raising it again is a second crossing. */
function secondCrossing(mainPolicy, prPolicy) {
  const r = makeRepo('bc-ae-');
  repos.push(r);
  r.write(CONFIG, mainPolicy);
  r.write(GATE, '// gate\n');
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('first raise', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  if (prPolicy === null) r.remove(CONFIG); else r.write(CONFIG, prPolicy);
  r.write('baseline.json', { files: { 'big.mjs': 1300 } });
  r.commit('second raise', '2026-11-20T12:00:00Z');
  return r;
}

test('measured: a first raise is 0 and a second crossing is 1, and neither says NOT ADOPTED or ADOPTED ELSEWHERE', () => {
  const pass = repo({ [CONFIG]: BUDGETS, 'baseline.json': { files: { 'big.mjs': 1100 } } }, { 'baseline.json': { files: { 'big.mjs': 1200 } } });
  const ok = cli(pass.dir, ['--base', 'main']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const refused = cli(secondCrossing(BUDGETS, BUDGETS).dir, ['--base', 'main']);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  for (const res of [ok, refused]) assert.doesNotMatch(res.stdout, /NOT ADOPTED|ADOPTED ELSEWHERE/);
});

test('NOT ADOPTED is exit 3 (2 with --require-config) and a fleet info finding, never worded as a pass', () => {
  const r = repo({ 'a.txt': 'a' }, { 'a.txt': 'b' });
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stdout, /NOT ADOPTED/);
  assert.doesNotMatch(res.stdout, /clean|ADOPTED ELSEWHERE/);
  assert.equal(cli(r.dir, ['--base', 'main', '--require-config']).status, 2);
  // --report shares the judged run's rule, --require-config included.
  assert.equal(cli(r.dir, ['--report', '--base', 'main']).status, 3);
  assert.equal(cli(r.dir, ['--report', '--base', 'main', '--require-config']).status, 2);
});

test('a package.json that is a symlink is a broken npm declaration: its blob is link text, never the package', () => {
  const r = repo({ [CONFIG]: { adoptedElsewhere: { ...DECL, by: 'npm run budget' } }, 'a.txt': 'a' });
  r.write('.linktext', '{"scripts":{"budget":"true"}}');
  const id = r.git(['hash-object', '-w', '.linktext']);
  r.remove('.linktext');
  r.git(['update-index', '--add', '--cacheinfo', `120000,${id},package.json`]);
  r.git(['commit', '-q', '-m', 'symlink package'], { GIT_COMMITTER_DATE: '2026-11-21T12:00:00Z', GIT_AUTHOR_DATE: '2026-11-21T12:00:00Z' });
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /BROKEN DECLARATION.*package\.json at the head is blob mode 120000/);
});

test('a declaration name or reason with a control character is an invalid policy (it could forge an output line)', () => {
  for (const decl of [{ ...DECL, name: 'gate\nREFUSED x' }, { ...DECL, reason: 'ok\u001b[32m green' }]) {
    const res = cli(repo(declared(decl), { 'a.txt': 'b' }).dir, ['--base', 'main']);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stdout, /is invalid: .*printable/);
  }
});

test('ADOPTED ELSEWHERE by a committed file: exit 4 in every mode, names the gate and path, says nothing was measured', () => {
  const r = repo(declared(), { 'a.txt': 'b' });
  for (const args of [['--base', 'main'], ['--base', 'main', '--require-config'], ['--report', '--base', 'main', '--near-ceiling', '--paths', 'a.txt']]) {
    const res = cli(r.dir, args);
    assert.equal(res.status, 4, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /ADOPTED ELSEWHERE: own-budget-gate \(scripts\/own-gate\.mjs\)/);
    assert.match(res.stdout, /measured nothing/);
    assert.doesNotMatch(res.stdout, /clean|NOT ADOPTED|no raise/);
  }
  const json = JSON.parse(cli(r.dir, ['--base', 'main', '--json']).stdout);
  assert.equal(json.policy, 'elsewhere');
  assert.equal(json.exitCode, 4);
  assert.equal(json.adoptedElsewhere.verified, true);
  assert.equal(json.global, null);
  const census = cli(r.dir, ['--census', 'file-size/big.mjs']);
  assert.equal(census.status, 2);
  assert.match(census.stderr, /adopted elsewhere/);
});

test('ADOPTED ELSEWHERE by an npm script defined in what the merge lands: exit 4', () => {
  const r = repo({ [CONFIG]: { adoptedElsewhere: { ...DECL, by: 'npm run budgets:check' } }, 'package.json': { scripts: { 'budgets:check': 'node x.mjs' } } }, { 'a.txt': 'b' });
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /npm script "budgets:check" is defined at the base \(this change leaves it as at the merge-base\)/);
});

test('a broken declaration is exit 2 and says BROKEN DECLARATION, naming what is missing', () => {
  const npm = (pkg) => ({ [CONFIG]: { adoptedElsewhere: { ...DECL, by: 'npm run budgets:check' } }, ...(pkg === undefined ? {} : { 'package.json': pkg }) });
  const cases = [
    [repo(declared(), { [GATE]: null }), /scripts\/own-gate\.mjs does not exist at the head/],
    [repo(npm(undefined), { 'a.txt': 'b' }), /package\.json does not exist at the base/],
    [repo(npm([]), { 'a.txt': 'b' }), /not a JSON object/],
    [repo(npm({ scripts: { 'budgets:check': '' } }), { 'a.txt': 'b' }), /defines no such script/],
    [repo(npm({ scripts: {} }), { 'a.txt': 'b' }), /defines no such script/],
  ];
  for (const [r, why] of cases) {
    const res = cli(r.dir, ['--base', 'main']);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stdout, /UNMEASURED — BROKEN DECLARATION/);
    assert.match(res.stdout, why);
    assert.doesNotMatch(res.stdout, /ADOPTED ELSEWHERE:/);
    assert.equal(cli(r.dir, ['--report', '--base', 'main']).status, 2);
  }
});

test('negative control: the same declaration with its file present is 4, removed is 2 (one variable)', () => {
  assert.equal(cli(repo(declared(), { 'a.txt': 'b' }).dir, ['--base', 'main']).status, 4);
  assert.equal(cli(repo(declared(), { [GATE]: null }).dir, ['--base', 'main']).status, 2);
});

test('a declared path that is a symlink is broken: its blob is link text, not a gate', () => {
  const r = repo({ [CONFIG]: { adoptedElsewhere: DECL }, 'real-gate.mjs': '// gate\n' });
  r.write('.linktext', 'real-gate.mjs');
  const id = r.git(['hash-object', '-w', '.linktext']);
  r.remove('.linktext');
  r.git(['update-index', '--add', '--cacheinfo', `120000,${id},${GATE}`]);
  r.git(['commit', '-q', '-m', 'symlink gate'], { GIT_COMMITTER_DATE: '2026-11-21T12:00:00Z', GIT_AUTHOR_DATE: '2026-11-21T12:00:00Z' });
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /BROKEN DECLARATION.*mode 120000, not a regular file/);
});

test('policy transitions: the base wins for loosening, the head may rename the gate or tighten to measured budgets', () => {
  const renamed = repo(declared(), { [CONFIG]: { adoptedElsewhere: { ...DECL, by: 'scripts/renamed-gate.mjs' } }, [GATE]: null, 'scripts/renamed-gate.mjs': '// gate\n' });
  const ren = cli(renamed.dir, ['--base', 'main']);
  assert.equal(ren.status, 4, ren.stdout + ren.stderr);
  assert.match(ren.stdout, /renamed-gate\.mjs/);

  // Tightening: the head switches to CES's own budgets and is measured by them, so a second crossing is refused.
  assert.equal(cli(secondCrossing({ adoptedElsewhere: DECL }, BUDGETS).dir, ['--base', 'main']).status, 1);
  // Loosening is refused: base budgets still measure a head that swaps to a declaration.
  assert.equal(cli(secondCrossing(BUDGETS, { adoptedElsewhere: DECL }).dir, ['--base', 'main']).status, 1);

  const dropped = repo(declared(), { [CONFIG]: null });
  const drop = cli(dropped.dir, ['--base', 'main']);
  assert.equal(drop.status, 4, drop.stdout + drop.stderr);
  assert.match(drop.stdout, /the head removes the declaration/);

  const invalidHead = repo(declared(), { [CONFIG]: { adoptedElsewhere: { ...DECL, by: 'npm run a b' } } });
  const inv = cli(invalidHead.dir, ['--base', 'main']);
  assert.equal(inv.status, 2, inv.stdout + inv.stderr);
  assert.match(inv.stdout, /at head is invalid/);
});

test('a base declaration whose gate main added after this branch was cut is verified at the base (the merge keeps it)', () => {
  const r = makeRepo('bc-ae-');
  repos.push(r);
  r.write('a.txt', 'a');
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('README.md', 'docs only\n');
  r.commit('docs only', '2026-11-05T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.write(CONFIG, { adoptedElsewhere: DECL });
  r.write(GATE, '// gate\n');
  r.commit('declare own gate', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', 'pr']);
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /at the base \(this change leaves it as at the merge-base\)/);
  // A gate present at the merge-base and removed by this change is still broken.
  assert.equal(cli(repo(declared(), { [GATE]: null }).dir, ['--base', 'main']).status, 2);
});

test('a gate this change leaves untouched but main deleted is broken: the merge would not have it', () => {
  const r = makeRepo('bc-ae-');
  repos.push(r);
  r.write(GATE, '// gate\n');
  r.write('a.txt', 'a');
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('README.md', 'docs only\n');
  r.commit('docs only', '2026-11-05T12:00:00Z');
  r.git(['checkout', '-q', 'main']);
  r.remove(GATE);
  r.write(CONFIG, { adoptedElsewhere: DECL });
  r.commit('declare, but delete the gate', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', 'pr']);
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /BROKEN DECLARATION.*does not exist at the base/);
});

test('fleet check: elsewhere and none are info, a broken declaration blocks, every document schema-valid', () => {
  const run = (r) => {
    const baseOid = r.git(['rev-parse', 'main']);
    const doc = { schemaVersion: 1, phase: 'ready', baseOid, sessions: [{ id: 's', oid: r.git(['rev-parse', 'HEAD']) }] };
    const out = JSON.parse(cli(r.dir, ['--format', 'fleet-check'], JSON.stringify(doc)).stdout);
    assert.ok(CheckOutputSchema.safeParse(out).success, JSON.stringify(out));
    return out.findings;
  };
  const elsewhere = run(repo(declared(), { 'a.txt': 'b' }));
  assert.equal(elsewhere.length, 1);
  assert.equal(elsewhere[0].level, 'info');
  assert.match(elsewhere[0].message, /ADOPTED ELSEWHERE/);
  const none = run(repo({ 'a.txt': 'a' }, { 'a.txt': 'b' }));
  assert.deepEqual(none.map((f) => f.level), ['info']);
  assert.match(none[0].message, /NOT ADOPTED/);
  const broken = run(repo(declared(), { [GATE]: null }));
  assert.equal(broken[0].level, 'block');
  assert.match(broken[0].message, /BROKEN DECLARATION/);
});

test('ship-train: elsewhere and none are not refusals; a broken declaration is budget-crossing-unmeasured', () => {
  const judge = (r) => evaluate({ run: r.run, base: 'main', head: 'HEAD' });
  assert.equal(budgetRefusal(judge(repo(declared(), { 'a.txt': 'b' }))), null);
  assert.equal(budgetRefusal(judge(repo({ 'a.txt': 'a' }, { 'a.txt': 'b' }))), null);
  assert.equal(budgetRefusal(judge(repo(declared(), { [GATE]: null }))).code, 'budget-crossing-unmeasured');
});

test('newlines unit end to end: a wc -l count of 90 against a ceiling of 100 reads 90%, where lines reads 91%', () => {
  const pct = (unit) => {
    const policy = { nearCeilingPct: 90, budgets: [{ ...BUDGETS.budgets[0], unit }] };
    const r = repo({ [CONFIG]: policy, 'baseline.json': { files: { 'big.mjs': 100 } }, 'big.mjs': lines(90) }, { 'a.txt': 'b' });
    const res = cli(r.dir, ['--report', '--base', 'main', '--near-ceiling', '--paths', 'big.mjs']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    return res.stdout;
  };
  assert.match(pct('newlines'), /NEAR CEILING file-size\/big\.mjs: 90\/100 \(90%\)/);
  assert.match(pct('lines'), /NEAR CEILING file-size\/big\.mjs: 91\/100 \(91%\)/);
});

test('caller shape: the documented set -e snippet continues on 0, 3 and 4 and stops on 1 and 2', { skip: spawnSync('bash', ['-c', 'true']).status !== 0 && 'no bash' }, () => {
  const fixtures = {
    0: repo({ [CONFIG]: BUDGETS, 'baseline.json': { files: { 'big.mjs': 1100 } } }, { 'baseline.json': { files: { 'big.mjs': 1200 } } }),
    1: secondCrossing(BUDGETS, BUDGETS),
    2: repo(declared(), { [GATE]: null }),
    3: repo({ 'a.txt': 'a' }, { 'a.txt': 'b' }),
    4: repo(declared(), { 'a.txt': 'b' }),
  };
  const fwd = (p) => p.replaceAll('\\', '/');
  for (const [code, r] of Object.entries(fixtures)) {
    const script = `s=0; "${fwd(process.execPath)}" "${fwd(CLI)}" --base main >/dev/null || s=$?; case $s in 0|3|4) ;; *) exit $s ;; esac; echo reached`;
    const res = spawnSync('bash', ['-e', '-c', script], { cwd: r.dir, encoding: 'utf8' });
    if (['0', '3', '4'].includes(code)) assert.equal(res.stdout.trim(), 'reached', `exit ${code}: ${res.stderr}`);
    else { assert.equal(res.status, Number(code), `exit ${code}: ${res.stderr}`); assert.doesNotMatch(res.stdout, /reached/); }
  }
});
