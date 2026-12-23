/**
 * Tests for scripts/lib/quickfix-patterns.mjs
 * Plan ACs: AC14, AC15, AC16, AC54, AC56, AC63 (redact-then-truncate).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  PATTERNS,
  SUPPRESS_BY_EXT,
  normalisePath,
  isSensitivePath,
  hasSuppression,
  matchPatterns,
  _getResolvedPolicyForTest,
} from '../scripts/lib/quickfix-patterns.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QUICKFIX_PATTERNS_PATH = path.resolve(__dirname, '../scripts/lib/quickfix-patterns.mjs');

describe('PATTERNS schema', () => {
  it('AC14 — at least 10 entries; each has name/severity/regex/suggestion', () => {
    assert.ok(PATTERNS.length >= 10, `expected ≥10 patterns, got ${PATTERNS.length}`);
    for (const p of PATTERNS) {
      assert.ok(typeof p.name === 'string' && p.name.length > 0, 'name required');
      assert.ok(['low', 'medium', 'high'].includes(p.severity), `severity invalid: ${p.severity}`);
      assert.ok(p.regex instanceof RegExp, 'regex required');
      assert.ok(typeof p.suggestion === 'string' && p.suggestion.length > 0, 'suggestion required');
    }
  });

  it('names are unique', () => {
    const names = PATTERNS.map(p => p.name);
    assert.equal(new Set(names).size, names.length, `duplicate pattern name(s) in ${JSON.stringify(names)}`);
  });

  it('optional fields (multiline, langGuard, nearby) have valid shapes when present (code-audit R1 Sustainability finding)', () => {
    for (const p of PATTERNS) {
      if ('multiline' in p) {
        assert.equal(typeof p.multiline, 'boolean', `${p.name}: multiline must be boolean`);
      }
      if ('langGuard' in p) {
        assert.ok(p.langGuard instanceof RegExp, `${p.name}: langGuard must be a RegExp`);
      }
      if ('nearby' in p) {
        assert.ok(p.multiline === true, `${p.name}: nearby is only meaningful on a multiline pattern`);
        assert.ok(Array.isArray(p.nearby.tokens) && p.nearby.tokens.length > 0, `${p.name}: nearby.tokens must be a non-empty array`);
        for (const t of p.nearby.tokens) {
          assert.ok(t instanceof RegExp, `${p.name}: every nearby.tokens entry must be a RegExp`);
          assert.ok(!t.global && !t.sticky, `${p.name}: nearby.tokens entries must not carry the g or y flag (stateful .test() would leak lastIndex across candidate windows)`);
        }
        assert.ok(typeof p.nearby.windowChars === 'number' && p.nearby.windowChars > 0, `${p.name}: nearby.windowChars must be a positive number`);
      }
    }
  });
});

describe('normalisePath', () => {
  it('replaces backslashes with forward slashes', () => {
    assert.equal(normalisePath('a\\b\\c'), 'a/b/c');
  });

  it('strips drive letter', () => {
    assert.equal(normalisePath('C:/git/repo/.env'), 'git/repo/.env');
  });

  it('lowercases', () => {
    assert.equal(normalisePath('FOO/BAR.JS'), 'foo/bar.js');
  });

  it('strips leading ./', () => {
    assert.equal(normalisePath('./a/b'), 'a/b');
  });

  it('handles non-string input safely', () => {
    assert.equal(normalisePath(null), '');
    assert.equal(normalisePath(undefined), '');
  });
});

describe('isSensitivePath — AC54 + §13.A basename matching', () => {
  const sensitive = [
    '.env',
    '.env.local',
    '.env.production',
    'secrets.json',
    'secrets.yml',
    'credentials.json',
    'foo.pem',
    'foo.key',
    'foo.crt',
    'secrets/api-keys.json',
    '.aws/credentials',
    '.ssh/id_rsa',
    '/Users/foo/repo/.env',                 // absolute (Posix)
    'C:\\repo\\.env',                        // absolute (Windows)
    '/home/me/.aws/credentials',
    'SECRETS/keys.json',                    // case-insensitive
  ];
  for (const p of sensitive) {
    it(`true for ${p}`, () => assert.equal(isSensitivePath(p), true));
  }

  // Canonical superset (plan WS3) now also classifies `foo.env` as sensitive
  // — a hardening upgrade from the legacy "only dot-env" rule. Tests below
  // pin the broadened-but-correct behaviour.
  const sensitiveAfterMigration = ['myenv.env', 'production.env'];
  for (const p of sensitiveAfterMigration) {
    it(`true for ${p} (canonical superset)`, () => assert.equal(isSensitivePath(p), true));
  }

  const nonSensitive = [
    'src/auth.js',
    'README.md',
    'package.json',
    'src/keys/manager.js',                   // 'keys' isn't a sensitive dir
  ];
  for (const p of nonSensitive) {
    it(`false for ${p}`, () => assert.equal(isSensitivePath(p), false));
  }
});

describe('hasSuppression — language-aware (AC56)', () => {
  it('// in .js suppresses', () => {
    assert.equal(hasSuppression('catch {} // quickfix-hook:ignore', 'foo.js'), true);
  });

  it('# in .py suppresses', () => {
    assert.equal(hasSuppression('except: pass  # quickfix-hook:ignore', 'foo.py'), true);
  });

  it('// in .py does NOT suppress (wrong syntax for the language)', () => {
    assert.equal(hasSuppression('except: pass  // quickfix-hook:ignore', 'foo.py'), false);
  });

  it('# in .js does NOT suppress', () => {
    assert.equal(hasSuppression('catch {} # quickfix-hook:ignore', 'foo.js'), false);
  });

  it('default fallback accepts both forms for unknown extension', () => {
    assert.equal(hasSuppression('// quickfix-hook:ignore', 'foo.unknown'), true);
    assert.equal(hasSuppression('# quickfix-hook:ignore', 'foo.unknown'), true);
  });
});

describe('matchPatterns — pattern-by-pattern coverage', () => {
  it('empty-catch fires on `catch (e) {}`', () => {
    const m = matchPatterns('try { x } catch (e) {}', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'empty-catch'));
  });

  it('empty-catch fires on `catch {}`', () => {
    const m = matchPatterns('try { x } catch {}', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'empty-catch'));
  });

  it('TODO comment fires', () => {
    const m = matchPatterns('// TODO: figure this out', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'todo-fixme-hack'));
  });

  it('@ts-ignore without justification fires (in .ts)', () => {
    const m = matchPatterns('// @ts-ignore', { filePath: 'a.ts' });
    assert.ok(m.some(x => x.name === 'ts-ignore-no-justification'));
  });

  it('@ts-ignore WITH justification does NOT fire', () => {
    const m = matchPatterns('// @ts-ignore — third-party types broken', { filePath: 'a.ts' });
    assert.ok(!m.some(x => x.name === 'ts-ignore-no-justification'));
  });

  it('eslint-disable-next-line without rule fires', () => {
    const m = matchPatterns('// eslint-disable-next-line', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'eslint-disable-no-rule'));
  });

  it('# noqa without code (Python only) fires', () => {
    const m = matchPatterns('x = 1  # noqa', { filePath: 'a.py' });
    assert.ok(m.some(x => x.name === 'py-noqa-no-code'));
  });

  it('# noqa WITH code does NOT fire', () => {
    const m = matchPatterns('x = 1  # noqa: E501', { filePath: 'a.py' });
    assert.ok(!m.some(x => x.name === 'py-noqa-no-code'));
  });

  it('magic number in conditional fires', () => {
    const m = matchPatterns('if (count > 100) doThing()', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'magic-number-conditional'));
  });

  it('conditional with 0 / 1 / -1 does NOT fire', () => {
    const m1 = matchPatterns('if (x > 0) {}', { filePath: 'a.js' });
    assert.ok(!m1.some(x => x.name === 'magic-number-conditional'));
    const m2 = matchPatterns('if (x === 1) {}', { filePath: 'a.js' });
    assert.ok(!m2.some(x => x.name === 'magic-number-conditional'));
  });

  it('masked-error catch-and-return-null fires (HIGH)', () => {
    const m = matchPatterns('try { x } catch (e) { return null }', { filePath: 'a.js' });
    const hit = m.find(x => x.name === 'masked-error');
    assert.ok(hit);
    assert.equal(hit.severity, 'high');
  });

  it('disabled assertion fires', () => {
    const m1 = matchPatterns('xit("skipped test", () => {})', { filePath: 'a.test.js' });
    assert.ok(m1.some(x => x.name === 'disabled-assertion'));
    const m2 = matchPatterns('describe.skip("group", () => {})', { filePath: 'a.test.js' });
    assert.ok(m2.some(x => x.name === 'disabled-assertion'));
  });

  it('hardcoded localhost fallback fires', () => {
    const m = matchPatterns('const url = process.env.API || "localhost:3000"', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'hardcoded-localhost'));
  });

  it('hardcoded http URL fires', () => {
    const m = matchPatterns('const url = process.env.API || "http://example.com"', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'hardcoded-http-url'));
  });

  it('literal temp root fires for every shell-ambiguous spelling', () => {
    // Each of these names a DIFFERENT directory depending on whether the path
    // is interpreted by git-bash/MSYS, by Node on Windows, or on Linux.
    for (const src of [
      "const p = '/tmp/foo.json';",
      'const p = "C:/tmp/x";',
      'const p = `C:\\\\tmp\\\\x`;',
      "path.join(process.env.TEMP || '/tmp', f)",
      "const p = '/var/tmp/y';",
    ]) {
      const m = matchPatterns(src, { filePath: 'a.mjs' });
      assert.ok(m.some(x => x.name === 'literal-temp-root'), `expected a hit for: ${src}`);
    }
  });

  it('literal temp root does NOT fire on the two blessed forms or on lookalikes', () => {
    for (const src of [
      "fs.mkdtempSync(path.join(os.tmpdir(), 'prefix-'))", // blessed: disposable
      "scratchPath('eval', 'report.json')",                // blessed: inspectable
      "const s = '/tmpfs/notatemp';",                      // longer path segment
      'fetch("https://example.dev/tmpl")',                 // /tmpl inside a URL
    ]) {
      const m = matchPatterns(src, { filePath: 'a.mjs' });
      assert.ok(!m.some(x => x.name === 'literal-temp-root'), `unexpected hit for: ${src}`);
    }
  });
});

describe('matchPatterns — opt-outs and bails', () => {
  it('AC15 — // quickfix-hook:ignore on the same line suppresses', () => {
    const m = matchPatterns('try { x } catch {} // quickfix-hook:ignore', { filePath: 'a.js' });
    assert.equal(m.length, 0);
  });

  it('AC16 — input >80,000 chars returns empty', () => {
    const huge = 'x'.repeat(80_001);
    const m = matchPatterns(huge, { filePath: 'a.js' });
    assert.equal(m.length, 0);
  });

  it('returns empty on non-string input', () => {
    assert.deepEqual(matchPatterns(null), []);
    assert.deepEqual(matchPatterns(undefined), []);
  });

  it('langGuard — ts-ignore pattern does NOT fire in .py file', () => {
    const m = matchPatterns('@ts-ignore', { filePath: 'a.py' });
    assert.ok(!m.some(x => x.name === 'ts-ignore-no-justification'));
  });
});

describe('Audit Gemini-G3-M1 — multiline patterns', () => {
  it('empty-catch fires on `catch (e) {\\n  \\n}` (formatted multi-line)', () => {
    const code = 'try {\n  doThing()\n} catch (e) {\n  \n}\n';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'empty-catch'), `expected empty-catch in ${JSON.stringify(m)}`);
  });

  it('masked-error fires on `catch (e) {\\n  return null\\n}` (formatted multi-line)', () => {
    const code = 'try {\n  doThing()\n} catch (e) {\n  return null\n}\n';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'masked-error'), `expected masked-error in ${JSON.stringify(m)}`);
  });

  it('Audit Gemini-G4-L1 — // quickfix-hook:ignore on preceding line suppresses multi-line empty-catch', () => {
    const code = 'try {\n  doThing()\n} // quickfix-hook:ignore\ncatch (e) {\n}\n';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.equal(m.length, 0, 'preceding-line suppression should silence the multi-line match');
  });

  it('code-audit Gemini gate G1 — a suppressed match does not shadow a later unsuppressed one of the same pattern (and the false-positive-prone naive fix — the prior statement\'s own trailing ignore-comment leaking onto the next via the preceding-line rule — is guarded: exactly one hit, not zero or two)', () => {
    const code = 'try { a() } catch (e) {} // quickfix-hook:ignore\ntry { b() } catch (e) {}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.equal(m.filter(x => x.name === 'empty-catch').length, 1, 'expected exactly the second, unsuppressed catch to fire');
  });
});

describe('nearby extension-point robustness — exercised via the public matchPatterns() API (round-3 audit L1; code-audit R1 Structure finding — the internal toGlobalRegex/iterateRegexMatches helpers stay unexported, per the plan)', () => {
  it('preserves case-insensitivity through the global-regex iteration (flag preservation)', () => {
    // transaction-empty-catch's regex carries the `i` flag; a lowercase
    // SQL keyword must still satisfy `nearby` after the internal g-flag clone.
    const code = 'begin(() => {\n  try { a() } catch (e) {}\n});';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'));
  });

  it('does not corrupt pattern state across repeated matchPatterns() calls (no lastIndex leakage)', () => {
    const code = 'db.transaction(() => {\n  try { a() } catch (e) {}\n});';
    const first = matchPatterns(code, { filePath: 'a.js' });
    const second = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(first.some(x => x.name === 'transaction-empty-catch'));
    assert.ok(second.some(x => x.name === 'transaction-empty-catch'), 'second call regressed — source regex was likely mutated by the first');
  });

  it('iterates past a non-qualifying candidate to find a later qualifying one (see also the transaction-empty-catch suite below)', () => {
    const code = 'try { a() } catch (e) {}\n' + 'x'.repeat(250) +
      '\ndb.transaction(() => {\n  try { b() } catch (e) {}\n});';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'));
  });

  it('consults fullFileText for the nearby window when the isolated diffText lacks context (code-audit Gemini gate G1, round 2)', () => {
    const diffText = 'try { a() } catch (e) {}';
    const fullFileText = `function doWork() {\n  db.transaction(() => {\n    ${diffText}\n  });\n}`;
    const withoutContext = matchPatterns(diffText, { filePath: 'a.js' });
    assert.ok(!withoutContext.some(x => x.name === 'transaction-empty-catch'), 'isolated snippet alone should not see the transaction wrapper');
    const withContext = matchPatterns(diffText, { filePath: 'a.js', fullFileText });
    assert.ok(withContext.some(x => x.name === 'transaction-empty-catch'), 'fullFileText should let nearby see the transaction wrapper outside the edited snippet');
  });

  it('falls back to the diffText-only window when the match text is not found in fullFileText', () => {
    const diffText = 'try { a() } catch (e) {}';
    const m = matchPatterns(diffText, { filePath: 'a.js', fullFileText: 'this file does not contain the catch block at all' });
    assert.ok(!m.some(x => x.name === 'transaction-empty-catch'));
  });
});

describe('matchPatterns — transaction-empty-catch (Pattern Contract)', () => {
  it('fires on an empty catch near a .transaction( call', () => {
    const code = 'db.transaction(async () => {\n  try { x() } catch (e) {}\n})';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'));
  });

  it('does NOT fire when the transaction keyword is outside the 200-char window', () => {
    const filler = 'x'.repeat(250);
    const code = `db.transaction(() => { ${filler} });\ntry { y() } catch (e) {}`;
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'transaction-empty-catch'));
  });

  it('a non-qualifying catch before a qualifying one does not shadow it (round-2 M1)', () => {
    const code = 'try { a() } catch (e) { logger.error(e); }\n' +
      'x'.repeat(250) +
      '\ndb.transaction(() => {\n  try { b() } catch (e) {}\n});';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'));
  });

  it('a transaction keyword inside a comment near an unrelated catch is a KNOWN accepted false positive', () => {
    const code = '// BEGIN transaction here\ntry { a() } catch (e) {}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'), 'documented false positive — no comment/string awareness');
  });

  it('lowercase begin/commit/rollback fire; BEGINNER does not', () => {
    const beginner = 'BEGINNER_MODE(() => {\n  try { a() } catch (e) {}\n});';
    assert.ok(!matchPatterns(beginner, { filePath: 'a.js' }).some(x => x.name === 'transaction-empty-catch'));
    const lowercase = 'begin(() => {\n  try { a() } catch (e) {}\n});';
    assert.ok(matchPatterns(lowercase, { filePath: 'a.js' }).some(x => x.name === 'transaction-empty-catch'));
  });

  it('does NOT fire on a rollback or a rethrow (Gemini gate G2 round 3)', () => {
    const rollback = 'db.transaction(() => {\n  try { a() } catch (e) { db.rollback(); }\n});';
    assert.ok(!matchPatterns(rollback, { filePath: 'a.js' }).some(x => x.name === 'transaction-empty-catch'));
    const rethrow = 'db.transaction(() => {\n  try { a() } catch (e) { throw e; }\n});';
    assert.ok(!matchPatterns(rethrow, { filePath: 'a.js' }).some(x => x.name === 'transaction-empty-catch'));
  });

  it('DOES fire on a logged-but-not-released catch (Gemini gate G2 round 3)', () => {
    const logged = 'db.transaction(() => {\n  try { a() } catch (e) { logger.error(e); }\n});';
    assert.ok(matchPatterns(logged, { filePath: 'a.js' }).some(x => x.name === 'transaction-empty-catch'));
  });

  it('rejects .md paths (langGuard)', () => {
    const code = 'db.transaction(() => {\n  try { a() } catch (e) {}\n});';
    assert.ok(!matchPatterns(code, { filePath: 'a.md' }).some(x => x.name === 'transaction-empty-catch'));
  });
});

describe('matchPatterns — valid-zero-coercion (Pattern Contract)', () => {
  it('does NOT fire on a non-numeric-suggestive identifier', () => {
    const m = matchPatterns('const x = enabled || false;', { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('does NOT fire on `qty || 0` (Gemini gate G1 round 1 — the safe case)', () => {
    const m = matchPatterns('const x = qty || 0;', { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on a non-zero literal or null fallback', () => {
    assert.ok(matchPatterns('const x = qty || 10;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('const x = qty || null;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on a negative-number or string-literal fallback (Gemini gate G2 round 2)', () => {
    assert.ok(matchPatterns('const x = index || -1;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns("const x = amount || '0';", { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on a template-literal string fallback (Gemini gate G3 round 3)', () => {
    const m = matchPatterns('const x = amount || `0`;', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('does NOT fire on ordinary English words containing the substring (Gemini gate G3 round 2)', () => {
    assert.ok(!matchPatterns("const x = country || 'US';", { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns("const x = summary || 'none';", { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns('const x = account || null;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on camelCase-suffix, snake_case-prefix, and snake_case-suffix identifiers', () => {
    assert.ok(matchPatterns('const x = itemCount || 10;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('const x = total_price || 0.5;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('const x = item_count || -1;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on a member-expression identifier (code-audit R1 — `row.count`, `stats.totalCount`, `item.price`)', () => {
    assert.ok(matchPatterns('return row.count || 10;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('const n = stats.totalCount || fallback;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('price: item.price || defaultPrice,', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('fires on decimal fallbacks starting with 0 (Gemini gate G1 round 4)', () => {
    assert.ok(matchPatterns('const x = total_price || 0.5;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(matchPatterns('const x = qty || 0.1;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('the reported decimal snippet is NOT truncated to the leading 0, and a negative decimal fires too (code-audit Gemini gate G2 — verified false positive; the `-?` optional-sign group is present, pinned here as a regression guard)', () => {
    const hit = matchPatterns('const x = total_price || 0.5;', { filePath: 'a.js' }).find(x => x.name === 'valid-zero-coercion');
    assert.ok(hit.snippet.includes('0.5'), `snippet should include the full "0.5", got: ${hit.snippet}`);
    assert.ok(matchPatterns('const x = qty || -0.5;', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('does NOT fire inside a bare boolean conditional (Gemini gate G3 round 4 — harmful-suggestion guard)', () => {
    const m = matchPatterns('if (itemCount || totalItems) { doSomething(); }', { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('DOES fire on a returned value-coercion (return is a valid anchor)', () => {
    const m = matchPatterns('return itemCount || totalItems;', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('does NOT fire on a comparison operator\'s trailing = (code-audit Gemini gate G2, round 2)', () => {
    assert.ok(!matchPatterns('if (itemCount === qty || totalItems) { x(); }', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns('if (itemCount !== qty || totalItems) { x(); }', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns('if (itemCount == qty || totalItems) { x(); }', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns('if (itemCount <= qty || totalItems) { x(); }', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
    assert.ok(!matchPatterns('if (itemCount >= qty || totalItems) { x(); }', { filePath: 'a.js' }).some(x => x.name === 'valid-zero-coercion'));
  });

  it('rejects .py paths (langGuard)', () => {
    const m = matchPatterns('const x = qty || 10;', { filePath: 'a.py' });
    assert.ok(!m.some(x => x.name === 'valid-zero-coercion'));
  });

  it('suggestion matches the Pattern Contract exactly', () => {
    const m = matchPatterns('const x = qty || 10;', { filePath: 'a.js' });
    const hit = m.find(x => x.name === 'valid-zero-coercion');
    assert.equal(hit.suggestion, 'Coercing a falsy value here silently overwrites a valid 0 with a different default. Use `??` (nullish coalescing) so 0 survives and only null/undefined are replaced.');
  });
});

describe('matchPatterns — fail-open-auth-return-true / fail-open-auth-assignment (Pattern Contract)', () => {
  it('fail-open-auth-return-true fires with an auth-context token within the window', () => {
    const code = 'function check() {\n  try { isAuthorized(); } catch (e) { return true; }\n}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'fail-open-auth-return-true'));
  });

  it('fail-open-auth-return-true does NOT fire with no auth context nearby', () => {
    const code = 'function parse() {\n  try { JSON.parse(x); } catch (e) { return true; }\n}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'fail-open-auth-return-true'));
  });

  it('fail-open-auth-return-true fires on the optional-catch-binding form (round-3 M1)', () => {
    const code = 'function check() {\n  try { isAuthorized(); } catch { return true; }\n}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'fail-open-auth-return-true'));
  });

  it('fail-open-auth-assignment fires on a bare auth-named assignment', () => {
    const m = matchPatterns('try { x() } catch (e) { authorized = true; }', { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('fail-open-auth-assignment fires on the optional-catch-binding form and member-assignment forms (round-3 M1/M2)', () => {
    assert.ok(matchPatterns('try { x() } catch { authorized = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
    assert.ok(matchPatterns('try { x() } catch (e) { ctx.authorized = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
    assert.ok(matchPatterns('try { x() } catch (e) { session.accessGranted = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('fail-open-auth-assignment does NOT fire on a non-auth-sounding final property (round-3 M2 precision guard)', () => {
    const m = matchPatterns('try { x() } catch (e) { ctx.ready = true; }', { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('does NOT fire on explicitly SECURE fail-closed assignments (Gemini gate G1 round 2)', () => {
    assert.ok(!matchPatterns('try { x() } catch (e) { unauthorized = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
    assert.ok(!matchPatterns('try { x() } catch (e) { disallowed = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('does NOT count an unauthorized-named nearby variable as auth context for fail-open-auth-return-true', () => {
    const code = 'function check() {\n  const unauthorized = getFlag();\n  try { x(); } catch (e) { return true; }\n}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(!m.some(x => x.name === 'fail-open-auth-return-true'));
  });

  it('DOES fire on compound camelCase/snake_case auth identifiers (Gemini gate G1 round 3)', () => {
    assert.ok(matchPatterns('try { x() } catch (e) { accessGranted = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
    assert.ok(matchPatterns('try { x() } catch (e) { user_authorized = true; }', { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('DOES count a compound auth token (hasPermission) as nearby context for fail-open-auth-return-true', () => {
    const code = 'function check() {\n  try { hasPermission(); } catch (e) { return true; }\n}';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'fail-open-auth-return-true'));
  });

  it('both fail-open-auth-* patterns fire when the dangerous statement is not the sole content of the catch block (Gemini gate G2 round 1)', () => {
    const returnTrue = 'function check() {\n  try { isAuthorized(); } catch (e) { log(e); return true; }\n}';
    assert.ok(matchPatterns(returnTrue, { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-return-true'));
    const assignment = 'try { x() } catch (e) { console.error(e); authorized = true; }';
    assert.ok(matchPatterns(assignment, { filePath: 'a.js' }).some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('rejects .md paths (langGuard)', () => {
    const code = 'try { x() } catch (e) { authorized = true; }';
    assert.ok(!matchPatterns(code, { filePath: 'a.md' }).some(x => x.name === 'fail-open-auth-assignment'));
  });

  it('suggestions match the Pattern Contract exactly', () => {
    const returnTrue = matchPatterns('function check() {\n  try { isAuthorized(); } catch (e) { return true; }\n}', { filePath: 'a.js' })
      .find(x => x.name === 'fail-open-auth-return-true');
    assert.equal(returnTrue.suggestion, 'Catch-and-return-true near an authorization check fails OPEN — an error becomes "access granted." Fail closed: return/throw the real error, or return false.');
    const assignment = matchPatterns('try { x() } catch (e) { authorized = true; }', { filePath: 'a.js' })
      .find(x => x.name === 'fail-open-auth-assignment');
    assert.equal(assignment.suggestion, 'Catch block sets an auth-sounding flag to true — fails OPEN on error. Fail closed: set it false (or leave unset) and surface/log the real failure.');
  });
});

describe('matchPatterns — accepted overlap between new and existing patterns (round-1 audit M5)', () => {
  it('a canonical masked catch inside a transaction window fires BOTH masked-error and transaction-empty-catch', () => {
    const code = 'db.transaction(() => {\n  try { a() } catch (e) { return null; }\n});';
    const m = matchPatterns(code, { filePath: 'a.js' });
    assert.ok(m.some(x => x.name === 'masked-error'));
    assert.ok(m.some(x => x.name === 'transaction-empty-catch'));
  });
});

describe('quickfix env-var policy migration (failure-contract refactor, Round 1 H3 + Round 2 M3)', () => {
  it('_getResolvedPolicyForTest() with no env override matches the unchanged defaults (weaker check — see the child-process test below for the actual migration proof)', () => {
    const resolved = _getResolvedPolicyForTest();
    assert.deepEqual(resolved, { skipThreshold: 0.20, minHits: 10 });
  });

  it('spawns a fresh process to prove quickfix-patterns.mjs actually imports the shared validated parser, not a bare parseFloat/parseInt (Round 2 fix M3)', () => {
    // '0.2junk' can't distinguish the two implementations: parseFloat('0.2junk')
    // (the OLD behavior) is ALSO 0.2, coincidentally equal to the new fallback
    // default. '0.7junk' genuinely differs: legacy parseFloat -> 0.7; the new
    // validator rejects it (Number('0.7junk') is NaN) -> falls back to 0.20.
    const moduleUrl = pathToFileURL(QUICKFIX_PATTERNS_PATH).href;
    const script = `import { _getResolvedPolicyForTest } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(_getResolvedPolicyForTest()));`;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        LEARNING_QUICKFIX_SKIP_THRESHOLD: '0.7junk',
        LEARNING_QUICKFIX_MIN_HITS: '25junk',
      },
    });
    // The malformed env values trigger quickfix-policy.mjs's validator
    // warnings, which go to stderr — stdout must carry ONLY the JSON line
    // from _getResolvedPolicyForTest's own console.log.
    const resolved = JSON.parse(stdout);
    assert.equal(resolved.skipThreshold, 0.20, 'legacy parseFloat("0.7junk") would be 0.7 — 0.20 proves the new validator rejected it');
    assert.equal(resolved.minHits, 10, 'legacy parseInt("25junk", 10) would be 25 — 10 proves the new validator rejected it');
  });
});

describe('AC63 §15.A — redact BEFORE truncate', () => {
  it('long secret-shaped string in matched line is redacted, not partially truncated', () => {
    // Construct a line that triggers todo-fixme + contains a long fake key
    // The key shape should be caught by the redactor; if redact happens AFTER
    // truncation, the slice could leave half the key visible.
    const line = '// TODO: fix this, sk-' + 'A'.repeat(60) + '_long_secret_token_value_here';
    const m = matchPatterns(line, { filePath: 'a.js' });
    const todo = m.find(x => x.name === 'todo-fixme-hack');
    assert.ok(todo, 'todo pattern should fire');
    // The snippet must NOT contain the unredacted secret prefix `sk-AAAA...`
    // (redactor replaces it with [REDACTED:...] markers per secret-patterns.mjs)
    assert.ok(!todo.snippet.includes('sk-AAAAAAAAAAAAAAAAAA'), `snippet leaked secret: ${todo.snippet}`);
  });
});

describe('Python patterns (docs/plans/python-readiness-fixes.md, Fix 4)', () => {
  const names = (src, filePath = 'a.py') => matchPatterns(src, { filePath }).map((m) => m.name);
  const table = {
    'py-swallowed-exception': {
      severity: 'medium',
      hit: [
        'try:\n    f()\nexcept:\n    pass', 'except Exception:\n    pass', 'except BaseException:\n    ...', 'except Exception: pass',
        'except: ...', '        except Exception as e:\n            pass', 'except (Exception):\n    pass',
        'except (Exception) as exc: pass', 'try:\r\n    f()\r\nexcept Exception:\r\n    pass\r\n',
        '    except Exception:\n\n        pass\n    finally:\n        close()', 'except Exception:\n    pass\n\nx = 1',
      ],
      silent: [
        'except KeyError: pass', 'except Exception:\n    log.exception("x")', 'except Exception:\n    pass\n    count += 1',
        'except Exception:\r\n    pass\r\n    count += 1\r\n', 'except Exception:\n    pass\n\n    # note\n    count += 1',
        'except Exception:  # best effort\n    pass', 'except Exception:\n    pass  # best effort',
        'except Exception:\n    # best effort\n    pass', 'except Exception: pass  # why', '# except: pass',
        '# quickfix-hook:ignore\nexcept Exception:\n    pass', 'except Exception:  # quickfix-hook:ignore\n    pass',
        'except ExceptionGroup:\n    pass', 'except Exception:\n    passed()',
      ],
    },
    'py-type-ignore-no-code': {
      severity: 'medium',
      hit: ['x = f()  # type: ignore', 'x = f()  #type:ignore\r', '# type: ignore'],
      silent: ['x = f()  # type: ignore[arg-type]', 'x = f()  # type: ignore  # stub is wrong', '# never write # type: ignore'],
    },
    'py-skip-no-reason': {
      severity: 'medium',
      hit: ['@pytest.mark.skip', '    @pytest.mark.skip()\r', '@unittest.skip', '@unittest.skip()', '    pytest.skip()', 'if x: pytest.skip()'],
      silent: [
        '@pytest.mark.skip(reason="flaky")', '@pytest.mark.skip("flaky")', '@unittest.skip("flaky")',
        '@pytest.mark.skipif(win, reason="x")', 'pytest.skip("no db")', '# @pytest.mark.skip', '# pytest.skip()',
        'Call pytest.skip() to skip.',
      ],
    },
    'py-tls-verify-disabled': {
      severity: 'high',
      hit: [
        'requests.get(u, verify=False)', 'httpx.Client(verify = False)', '    verify=False,', '    verify=False\r', '    verify = False,', '    verify = False)',
        'requests.get("https://x/#a", verify=False)', 'ctx = ssl._create_unverified_context()', 'ctx.verify_mode = ssl.CERT_NONE',
      ],
      silent: [
        'requests.get(u, verify=True)', 'requests.get(u, verify=ca_path)', 'if verify == False:', 'f(should_verify=False)',
        'verify = False', 'verify=False', '# requests.get(u, verify=False)', 'x = 1  # then call get(u, verify=False)',
        'msg = "never pass (verify=False)"', 'Do not pass verify=False here.', '# ssl.CERT_NONE is unsafe',
      ],
    },
  };

  for (const [name, { severity, hit, silent }] of Object.entries(table)) {
    it(`${name} fires`, () => {
      for (const src of hit) assert.deepEqual(names(src), [name], JSON.stringify(src));
      assert.equal(matchPatterns(hit[0], { filePath: 'a.py' })[0].severity, severity);
      assert.ok(names(hit[0], 'stubs/a.pyi').includes(name));
    });
    it(`${name} stays silent`, () => {
      for (const src of silent) assert.ok(!names(src).includes(name), JSON.stringify(src));
    });
    it(`${name} is Python only`, () => {
      for (const src of hit) assert.ok(!names(src, 'a.js').includes(name), JSON.stringify(src));
    });
  }

  it('disabled-assertion leaves Python files alone and still fires elsewhere', () => {
    for (const f of ['a.py', 'a.pyi']) assert.ok(!names('@unittest.skip("why")', f).includes('disabled-assertion'));
    assert.ok(!names('self.x.skip ("why")', 'a.py').includes('disabled-assertion'));
    assert.ok(names('it.skip("x")', 'a.test.js').includes('disabled-assertion'));
  });

  it('long hostile inputs finish quickly', () => {
    const start = Date.now();
    names('except Exception:\n    pass' + '\r\n# c\r'.repeat(5000));
    names('except:' + '\n   '.repeat(5000) + 'x');
    names('x = "' + '\\'.repeat(20_000));
    names(' '.repeat(20_000) + '(,'.repeat(10_000));
    assert.ok(Date.now() - start < 5000);
  });
});
