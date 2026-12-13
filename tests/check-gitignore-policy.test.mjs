/**
 * @fileoverview Cluster B / Phase 8 — the gitignore category gate.
 *
 * The rule this enforces exists because ignoring a path is easy and the
 * follow-up question is never asked: *if this is private and not regenerable,
 * where does it durably live?* Measured 2026-09-04, not asking it left 37
 * tech-debt entries on one disk and nowhere else.
 *
 * The grammar cases below are not hypothetical — a `pattern` followed by
 * `!exception` is the shape that made an earlier draft's binding rules
 * self-contradictory, and "P with nothing recoverable" is the contradiction the
 * category exists to surface.
 *
 * Plan: docs/plans/backlog-and-drift-reduction.md §2 gitignore grammar, §9.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseGroups, validateGroup, keyFor, analyse, nextBaseline, initRefusal, DEFAULT_BASELINE } from '../scripts/check-gitignore-policy.mjs';

describe('parseGroups — comment blocks bind downward', () => {
  test('one comment block covers the contiguous rules beneath it', () => {
    const g = parseGroups('# Category: A\nfoo/\nbar/\n');
    assert.equal(g.length, 1);
    assert.deepEqual(g[0].patterns, ['foo/', 'bar/']);
  });

  test('a blank line ends the group', () => {
    const g = parseGroups('# Category: A\nfoo/\n\n# Category: A\nbar/\n');
    assert.equal(g.length, 2);
    assert.deepEqual(g[0].patterns, ['foo/']);
    assert.deepEqual(g[1].patterns, ['bar/']);
  });

  test('a negation is a MEMBER of its group, not a separate case', () => {
    // The shape that broke the earlier "negations inherit the block above"
    // wording: under downward-only binding it could not be classified at all.
    const g = parseGroups('# Category: A\n.env\n.env.*\n!.env.example\n');
    assert.equal(g.length, 1);
    assert.deepEqual(g[0].patterns, ['.env', '.env.*', '!.env.example']);
    assert.deepEqual(validateGroup(g[0]), [], 'the negation inherits the group category');
  });

  test('a group that STARTS with a negation is an error', () => {
    const g = parseGroups('# Category: A\n!only-a-negation\n');
    const problems = validateGroup(g[0]);
    assert.ok(problems.some((p) => /may not START with a negation/.test(p)));
  });
});

describe('validateGroup — the category contract', () => {
  test('a rule with no Category fails', () => {
    const g = parseGroups('# just a note\nfoo/\n');
    assert.ok(validateGroup(g[0]).some((p) => /no `Category:` declared/.test(p)));
  });

  test('an unknown category fails', () => {
    const g = parseGroups('# Category: Z\nfoo/\n');
    assert.ok(validateGroup(g[0]).some((p) => /unknown category/.test(p)));
  });

  test('Category A needs nothing else', () => {
    assert.deepEqual(validateGroup(parseGroups('# Category: A\nfoo/\n')[0]), []);
  });

  test('Category P WITHOUT a durable home fails — the whole point of the category', () => {
    const g = parseGroups('# Category: P\n# Recoverable: the rows\n# Disposable: none\nfoo/\n');
    assert.ok(validateGroup(g[0]).some((p) => /requires `Durable home:`/.test(p)));
  });

  test('Category P with an EMPTY Recoverable half is a contradiction', () => {
    const g = parseGroups('# Category: P\n# Durable home: somewhere\n# Recoverable: none\n# Disposable: none\nfoo/\n');
    assert.ok(validateGroup(g[0]).some((p) => /contradiction/.test(p)),
      'private-and-load-bearing with nothing recoverable is either Category A, or it has a home');
  });

  test('Category P must state its disposable half explicitly, even when none', () => {
    const g = parseGroups('# Category: P\n# Durable home: the store\n# Recoverable: the rows\nfoo/\n');
    assert.ok(validateGroup(g[0]).some((p) => /requires `Disposable:`/.test(p)));
  });

  test('a fully declared P rule passes', () => {
    const g = parseGroups('# Category: P\n# Durable home: private Postgres\n# Recoverable: debt entries\n# Disposable: transcripts\nfoo/\n');
    assert.deepEqual(validateGroup(g[0]), []);
  });
});

describe('keyFor — reordering is not drift, weakening a claim is', () => {
  test('the key ignores line position', () => {
    const a = parseGroups('# Category: A\nfoo/\n')[0];
    // Same rule, same declaration, pushed further down the file by an unrelated
    // earlier group. A comment block with no rules beneath it yields no group,
    // so `bar/` is the first entry here and `foo/` the second.
    const groups = parseGroups('# Category: A\nbar/\n\n# Category: A\nfoo/\n');
    assert.equal(groups.length, 2);
    const b = groups[1];
    assert.deepEqual(b.patterns, ['foo/']);
    assert.notEqual(a.startLine, b.startLine, 'the two are at different lines');
    assert.equal(keyFor(a), keyFor(b), 'yet they key identically — reordering is not drift');
  });

  test('a comment block with no rules beneath it produces no group', () => {
    // A free-standing note (a file header, a section divider) is not a rule
    // group and must not be demanded to declare a category.
    assert.deepEqual(parseGroups('# just a note, nothing below it\n'), []);
  });

  test('the key CHANGES when a P rule weakens its recoverability claim', () => {
    const strong = parseGroups('# Category: P\n# Durable home: store\n# Recoverable: everything\n# Disposable: none\nfoo/\n')[0];
    const weak = parseGroups('# Category: P\n# Durable home: store\n# Recoverable: some of it\n# Disposable: none\nfoo/\n')[0];
    assert.notEqual(keyFor(strong), keyFor(weak),
      'a silently weakened claim must surface as drift, not slip through on an old baseline entry');
  });

  // The key joins patterns with `,` and fields with `|`; both are legal literal
  // characters in a .gitignore pattern. Unescaped, a NEW group could collide
  // with a baselined one and inherit its acceptance — the gate failing to fire.
  test('distinct groups never share a key, even when a pattern contains a separator', () => {
    const split = parseGroups('a\nb\n')[0];          // two patterns: a, b
    const joined = parseGroups('a,b\n')[0];          // one pattern:  a,b
    assert.notEqual(keyFor(split), keyFor(joined), 'a comma inside a pattern must not read as a pattern boundary');
    // A `|` in a pattern must not read as a field boundary: unescaped, both of
    // these keyed as `a|b|-|-|-|-`.
    const pipeInPattern = parseGroups('a|b\n')[0];
    const pipeInField = parseGroups('# Category: b\n# Recoverable: -|-\na\n')[0];
    assert.notEqual(keyFor(pipeInPattern), keyFor(pipeInField));
  });

  test('escaping is invisible for patterns with no separator — the committed baseline keys are unchanged', () => {
    assert.equal(keyFor(parseGroups('.audit-loop/cache/\n')[0]), '.audit-loop/cache/|-|-|-|-');
    assert.equal(keyFor(parseGroups('x.json\ny.json\n')[0]), 'x.json,y.json|-|-|-|-');
  });
});

describe('analyse — over the real .gitignore', () => {
  test('every Category P rule in this repo declares a durable home', async () => {
    const fs = await import('node:fs');
    const { groups } = analyse(fs.readFileSync('.gitignore', 'utf-8'));
    const pRules = groups.filter((g) => /^Category:\s*P$/m.test(g.comment));
    assert.ok(pRules.length >= 5, `expected the private rules to be declared, found ${pRules.length}`);
    for (const g of pRules) {
      assert.deepEqual(
        validateGroup(g), [],
        `Category P rule ${g.patterns.join(',')} is incomplete — a private path with no durable home is one disk failure from gone`,
      );
    }
  });
});

// Gate contract: scripts/gate-contracts/gitignore-policy-gate.json declares the
// executable gate `gitignore-policy-rejects-undeclared-rules`, whose poison pill
// empties the accepted baseline so every undeclared rule must surface.

describe('nextBaseline — --update-baseline can only shrink an existing baseline', () => {
  const findings = analyse('# old\nfoo/\n\n# new\nbar/\n').findings;
  const [oldKey] = findings.map((x) => x.key);

  test('a new undeclared group is refused', () => {
    const next = nextBaseline(findings, new Set([oldKey]));
    assert.deepEqual(next.refused.map((x) => x.patterns), [['bar/']]);
  });

  test('a fixed group drops out and nothing is refused', () => {
    const next = nextBaseline(findings.slice(0, 1), new Set([oldKey, 'gone/|-|-|-|-']));
    assert.deepEqual(next, { keys: [oldKey], refused: [] });
  });

  test('with no baseline yet the first one records everything', () => {
    assert.equal(nextBaseline(findings, null).keys.length, 2);
  });
});

describe('--update-baseline without a baseline file', () => {
  test('is refused unless --init says this is the first one', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const { spawnSync } = await import('node:child_process'); const { fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL('../scripts/check-gitignore-policy.mjs', import.meta.url));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitignore-init-'));
    try {
      const baseline = path.join(dir, 'b.json');
      const run = (...a) => spawnSync(process.execPath, [script, '--baseline', baseline, ...a], { encoding: 'utf8' });
      assert.equal(run('--update-baseline').status, 2);
      assert.equal(fs.existsSync(baseline), false);
      assert.equal(run('--update-baseline', '--init').status, 0);
      assert.equal(fs.existsSync(baseline), true);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('initRefusal — --init needs history that positively shows a first baseline', () => {
  const inRepo = new URL(`../${DEFAULT_BASELINE}`, import.meta.url);
  const git = (shallow, log) => (args) => (args[0] === 'rev-parse' ? shallow : log);
  const ok = (stdout) => ({ status: 0, stdout });

  test('git failing, a shallow clone and recorded history are each refused', async () => {
    const { fileURLToPath } = await import('node:url');
    const file = fileURLToPath(inRepo);
    assert.match(initRefusal(file, git({ status: null }, ok(''))), /full clone/);
    assert.match(initRefusal(file, git(ok('true\n'), ok(''))), /full clone/);
    assert.match(initRefusal(file, git(ok('false\n'), { status: 128, stdout: '' })), /could not read/);
    assert.match(initRefusal(file, git(ok('false\n'), ok('abc\n'))), /in git history/);
    assert.equal(initRefusal(file, git(ok('false\n'), ok(''))), null, 'control');
    const dotted = fileURLToPath(new URL('../..policy.json', import.meta.url));
    assert.match(initRefusal(dotted, git(ok('false\n'), ok('abc\n'))), /in git history/, 'a name that starts with two dots is still inside the repo');
  });
});
