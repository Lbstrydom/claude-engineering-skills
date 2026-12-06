/**
 * `scripts/lib/glob-match.mjs`: a doublestar-slash segment matches ZERO or more directories (git, vitest, minimatch and
 * `audit/glob-match.mjs` agree). Until 2026-12 the slash stayed literal, so `tests/<dstar>/x.test.js` missed `tests/x.test.js`.
 * Also pins what each importer does with the new matches (the change only ever ADDS matches).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { globMatch } from '../scripts/lib/glob-match.mjs';
import { globMatch as auditGlobMatch } from '../scripts/lib/audit/glob-match.mjs';
import { pathScope } from '../scripts/lib/security/predicates.mjs';
import { enumerateTrackedSources } from '../scripts/lib/accepted-debt-check.mjs';

const DS = '**';

describe('globMatch - a doublestar-slash segment matches zero or more directories', () => {
  const cases = [
    // [glob, path, expected]
    [`tests/${DS}/x.test.js`, 'tests/x.test.js', true],       // the reported miss: zero directories
    [`tests/${DS}/x.test.js`, 'tests/a/x.test.js', true],
    [`tests/${DS}/x.test.js`, 'tests/a/b/x.test.js', true],
    [`${DS}/x.test.js`, 'x.test.js', true],                    // the reported miss: leading, zero directories
    [`${DS}/x.test.js`, 'a/b/x.test.js', true],
    [`scripts/${DS}/*.mjs`, 'scripts/a.mjs', true],
    [`scripts/${DS}/*.mjs`, 'scripts/lib/a.mjs', true],
    [`a/${DS}/b/${DS}/c.txt`, 'a/b/c.txt', true],              // two of them
    [`a/${DS}/b/${DS}/c.txt`, 'a/x/b/y/z/c.txt', true],
    // what must NOT start matching
    [`tests/${DS}/x.test.js`, 'tests/ax.test.js', false],      // zero directories is not "zero characters of a name"
    [`tests/${DS}/x.test.js`, 'other/x.test.js', false],
    [`${DS}/x.test.js`, 'ax.test.js', false],
    [`${DS}/x.test.js`, 'x.test.jsx', false],
    [`scripts/${DS}/*.mjs`, 'scripts/a.cjs', false],
    [`scripts/${DS}/*.mjs`, 'tests/scripts/a.mjs', false],     // anchored
    // an EMBEDDED doublestar is not a whole segment: the slash stays literal (only a WHOLE segment collapses)
    [`src/test${DS}/*.js`, 'src/test-helper.js', false],
    [`src/test${DS}/*.js`, 'src/test-dir/x.js', true],
    [`tests/secret${DS}/x.js`, 'tests/secretx.js', false],
    [`src/foo${DS}/bar.js`, 'src/foobar.js', false],
    [`src/foo${DS}/bar.js`, 'src/foo/bar.js', true],
    [`a/${DS}/${DS}/b`, 'a/b', true],                           // consecutive whole segments collapse
    [`a/${DS}/${DS}/b`, 'a/x/y/b', true],
    // a control character in a glob is a literal (no sentinel characters are used)
    ['\x01', '\x01', true],
    ['\x01', '', false],
    ['\x00a', '\x00a', true],
    // unchanged semantics
    [`tests/${DS}`, 'tests/a/b.js', true],                     // a bare trailing doublestar still matches anything
    [`${DS}`, 'a/b/c', true],
    ['src/*.js', 'src/a.js', true],
    ['src/*.js', 'src/a/b.js', false],                         // a single star never crosses a slash
    ['src/?.js', 'src/a.js', true],
    ['src/?.js', 'src/ab.js', false],
    ['a.b', 'axb', false],                                     // regex metacharacters stay literal
    [`src\\${DS}\\a.js`, 'src/x/a.js', true],                  // backslashes normalise
  ];
  for (const [glob, p, expected] of cases) {
    it(`${glob}  vs  ${p}  ->  ${expected}`, () => assert.equal(globMatch(glob, p), expected));
  }

  it('agrees with audit/glob-match.mjs (the other matcher the repo ships) on every doublestar-slash case above', () => {
    const wholeSegmentOnly = (glob) => glob.includes(`${DS}/`) && !/[^/]\*\*\//.test(glob) && !/[\\?\x00\x01]/.test(glob);
    for (const [glob, p] of cases) if (wholeSegmentOnly(glob)) assert.equal(globMatch(glob, p), auditGlobMatch(glob, p), `${glob} vs ${p}`);
  });

  it('never LOSES a match: every pattern/path the old matcher accepted is still accepted', () => {
    // The old translation: the doublestar became ".*" with the slash literal. Anything that matched there still matches here.
    const oldMatch = (glob, p) => new RegExp(`^${glob.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*/g, '\x00').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').split('\x00').join('.*')}$`).test(p);
    const globs = [`a/${DS}/b`, `${DS}/b`, `a/${DS}`, `${DS}/*.js`, `a/${DS}/b/${DS}/c`, 'a/*/b', `${DS}`];
    const paths = ['a/b', 'a/x/b', 'a/x/y/b', 'b', 'x/b', 'a/b/c', 'a/x/b/y/c', 'a/b.js', 'x/y.js', 'y.js', '/b', 'a//b'];
    for (const g of globs) for (const p of paths) if (oldMatch(g, p)) assert.equal(globMatch(g, p), true, `${g} vs ${p}`);
  });
});

describe('importers - the new matches, pinned where a verdict could move', () => {
  it('security path-scope: the glob alone never demotes (the producer must agree too), so a newly matched root-level path cannot move a verdict by itself', () => {
    const config = { pathScope: { nonReachableGlobs: [`${DS}/tests/${DS}`] } };
    const rootLevel = (ruleId) => ({ ruleId, location: { repoRelativePath: 'tests/a.js' } });
    // glob matches tests/a.js NOW (it did not before); the producer says "not test": still no bucket, only a disagreement note.
    assert.deepEqual(pathScope(rootLevel('js/sqli'), config), { bucket: null, reason: 'path-scope:disagree-glob-only' });
    // both agree -> the (documented) demotion, as for any nested path before
    assert.deepEqual(pathScope(rootLevel('js/sqli/test'), config), { bucket: 'D', reason: 'path-scope:producer-and-glob-agree' });
    // producer says test, glob does not match -> unchanged
    assert.deepEqual(pathScope({ ruleId: 'js/sqli/test', location: { repoRelativePath: 'src/a.js' } }, config), { bucket: null, reason: 'path-scope:disagree-producer-only' });
  });

  it('accepted-debt-check: an allowed glob now covers the directory\'s own top-level files (as its author wrote it), and nothing outside it', () => {
    const listTrackedFiles = () => ({ ok: true, files: ['src/a.js', 'src/lib/b.js', 'other/c.js', 'tests/fixtures/d.js'] });
    const res = enumerateTrackedSources({ allowedGlobs: [`src/${DS}/*.js`], listTrackedFiles });
    assert.deepEqual(res.analyzed, ['other/c.js']);   // src/a.js was ANALYZED before (the glob missed it); the allowed set is now complete
    // negative control: without the allowed glob nothing is skipped (fixtures excluded by default)
    assert.deepEqual(enumerateTrackedSources({ listTrackedFiles }).analyzed, ['src/a.js', 'src/lib/b.js', 'other/c.js']);
  });
});
