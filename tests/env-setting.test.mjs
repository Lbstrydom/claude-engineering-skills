/**
 * @fileoverview Cluster B / Phase 3 — the pure `.env` writer. A secret-bearing
 * file (plan §8 R4): unrelated lines and secret values must survive byte-for-byte,
 * line endings preserved, no reformat unless asked.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyEnvSetting, resolveEnvValue } from '../scripts/lib/env-setting.mjs';
// parseEnvText is the oracle: it IS dotenv.parse (shared-cloud-config.mjs, inside the
// single-oracle chain). No second route to the package is opened from a test.
import { parseEnvText } from '../scripts/lib/shared-cloud-config.mjs';
const dotenv = { parse: parseEnvText };

describe('applyEnvSetting — insert / replace / remove', () => {
  test('insert appends key (+ optional comment) preserving prior lines', () => {
    const { text, changed } = applyEnvSetting('A=1\n', 'K', 'v', { comment: '# c' });
    assert.equal(changed, true);
    assert.match(text, /^A=1$/m);
    assert.match(text, /^# c$/m);
    assert.match(text, /^K=v$/m);
    assert.ok(text.endsWith('\n'));
  });

  test('replace updates in place, exactly once, leaving neighbours intact', () => {
    const { text } = applyEnvSetting('A=1\nK=old\nB=2\n', 'K', 'new');
    assert.equal(text.match(/^K=/gm).length, 1);
    assert.match(text, /^K=new$/m);
    assert.match(text, /^A=1$/m);
    assert.match(text, /^B=2$/m);
  });

  test('remove (value=null) drops the key and its managed comment', () => {
    const start = applyEnvSetting('A=1\n', 'K', 'v', { comment: '# managed' }).text;
    const { text, changed } = applyEnvSetting(start, 'K', null, { comment: '# managed' });
    assert.equal(changed, true);
    assert.doesNotMatch(text, /^K=/m);
    assert.doesNotMatch(text, /# managed/);
    assert.match(text, /^A=1$/m);
  });

  test('remove of an absent key is a genuine no-op (input returned verbatim)', () => {
    const { text, changed } = applyEnvSetting('A=1\n', 'K', null);
    assert.equal(changed, false);
    assert.equal(text, 'A=1\n');
  });
});

describe('applyEnvSetting — R4 safety invariants', () => {
  test('a secret value on an unrelated line is preserved byte-for-byte', () => {
    const secret = 'AZURE_OPENAI_API_KEY=7buo4CrRj5dpiT2fi737Tngg0OYfJ2Mhk';
    const { text } = applyEnvSetting(`${secret}\n`, 'AZURE_OPENAI_EMBED_DEPLOYMENT', 'text-embedding-3-large');
    assert.ok(text.includes(secret), 'the untouched secret line must survive verbatim');
  });

  test('does NOT collapse blank runs by default (no reformat)', () => {
    const { text } = applyEnvSetting('A=1\n\n\n\nB=2\n', 'K', 'v');
    assert.match(text, /A=1\n\n\n\nB=2/, 'the user\'s blank run stays untouched');
  });

  test('collapses blank runs only when reformat:true (legacy applyProviderSetting output)', () => {
    const { text } = applyEnvSetting('A=1\n\n\n\nB=2\n', 'K', 'v', { reformat: true });
    assert.doesNotMatch(text, /\n\n\n/);
  });

  test('CRLF files keep CRLF endings (no wholesale LF rewrite of a Windows .env)', () => {
    const { text } = applyEnvSetting('A=1\r\nB=2\r\n', 'K', 'v');
    assert.match(text, /A=1\r\n/);
    assert.match(text, /K=v\r\n?$/);
    assert.doesNotMatch(text, /[^\r]\n/, 'no bare LF should appear in a CRLF file');
  });

  test('absent file (empty text) creates the key', () => {
    const { text, changed } = applyEnvSetting('', 'K', 'v');
    assert.equal(changed, true);
    assert.equal(text, 'K=v\n');
  });

  test('terminal blank lines are NOT stripped in default mode (audit L1/M1)', () => {
    const { text } = applyEnvSetting('A=1\nK=old\n\n\n', 'K', 'new');
    assert.ok(text.endsWith('\n\n\n'), 'the user\'s terminal blank lines survive');
  });

  test('duplicate key: edits the LAST (dotenv-effective) assignment + drops earlier dupes (audit H3)', () => {
    const { text } = applyEnvSetting('K=first\nB=2\nK=second\n', 'K', 'new');
    assert.equal(text.match(/^K=/gm).length, 1, 'earlier duplicate removed');
    assert.match(text, /^K=new$/m);
    assert.match(text, /^B=2$/m);
  });

  test('a newline in value cannot inject an arbitrary assignment (audit d48b8d8a, HIGH)', () => {
    // Without the guard, `A=1\n` + key K + value `v\nINJECTED=owned` would land
    // in the file as TWO lines: `K=v` and `INJECTED=owned` — an attacker who
    // controls the value controls the file.
    assert.throws(
      () => applyEnvSetting('A=1\n', 'K', 'v\nINJECTED=owned'),
      /must not contain a line break/,
    );
  });

  test('a CRLF in value is caught too — not just bare LF', () => {
    assert.throws(
      () => applyEnvSetting('A=1\n', 'K', 'v\r\nINJECTED=owned'),
      /must not contain a line break/,
    );
  });

  test('a newline in key is refused the same way', () => {
    assert.throws(
      () => applyEnvSetting('A=1\n', 'K\nINJECTED=owned', 'v'),
      /must not contain a line break/,
    );
  });

  test('a newline in comment is refused the same way', () => {
    assert.throws(
      () => applyEnvSetting('A=1\n', 'K', 'v', { comment: '# c\nINJECTED=owned' }),
      /must not contain a line break/,
    );
  });

  test('an ordinary single-line value is unaffected by the guard', () => {
    const { text } = applyEnvSetting('A=1\n', 'K', 'plain-value');
    assert.match(text, /^K=plain-value$/m);
  });
});

describe('resolveEnvValue — observable value, not unrecoverable origin (H6/H10)', () => {
  const KEY = '__ENV_SETTING_TEST_KEY__';

  test('reads the value from the provided file text (not ambient dotenv)', () => {
    const r = resolveEnvValue(KEY, { envFileText: `${KEY}=from-file\nOTHER=x\n` });
    assert.equal(r.fileValue, 'from-file');
  });

  test('reports null fileValue when the key is absent from the file', () => {
    assert.equal(resolveEnvValue(KEY, { envFileText: 'OTHER=x\n' }).fileValue, null);
  });

  test('surfaces the live process.env value so the caller can detect shadowing', () => {
    const saved = process.env[KEY];
    process.env[KEY] = 'from-shell';
    try {
      const r = resolveEnvValue(KEY, { envFileText: `${KEY}=from-file\n` });
      assert.equal(r.liveValue, 'from-shell');
      assert.equal(r.fileValue, 'from-file');
      assert.notEqual(r.liveValue, r.fileValue, 'the caller warns on this difference');
    } finally {
      if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved;
    }
  });
});

describe('applyEnvSetting — dotenv `export KEY=value` form', () => {
  test('set replaces an `export K=` line, keeps the prefix, leaves no stale value', () => {
    const { text } = applyEnvSetting('A=1\nexport K=old\nB=2\n', 'K', 'new');
    assert.equal(text, 'A=1\nexport K=new\nB=2\n');
    assert.equal(dotenv.parse(text).K, 'new');
  });

  test('remove drops an `export K=` line (and its managed comment)', () => {
    const { text, changed } = applyEnvSetting('A=1\n# c\nexport K=old\n', 'K', null, { comment: '# c' });
    assert.equal(changed, true);
    assert.equal(text, 'A=1\n');
    assert.equal(dotenv.parse(text).K, undefined);
  });

  test('a non-export line stays non-export; a tab/extra-space export form is matched', () => {
    assert.equal(applyEnvSetting('K=old\n', 'K', 'n').text, 'K=n\n');
    const r = applyEnvSetting('export   K = old\n', 'K', 'n').text;
    assert.equal(dotenv.parse(r).K, 'n');
    assert.equal(r.match(/K=/g).length, 1);
  });

  test('duplicates mixing export and plain forms collapse to ONE line with the intended value', () => {
    for (const start of ['export K=a\nK=b\n', 'K=a\nexport K=b\n', 'export K=a\nB=1\nexport K=b\n']) {
      const { text } = applyEnvSetting(start, 'K', 'final');
      assert.equal(dotenv.parse(text).K, 'final', start);
      assert.equal(text.match(/\bK=/g).length, 1, start);
    }
  });

  test('`export` is not mistaken for part of another key', () => {
    const { text } = applyEnvSetting('exportK=1\nXK=2\n', 'K', 'v');
    assert.match(text, /^exportK=1$/m);
    assert.match(text, /^XK=2$/m);
    assert.match(text, /^K=v$/m);
  });
});

describe('applyEnvSetting — value must read back through dotenv', () => {
  // Each row is a value some caller could plausibly hold. Every one must either
  // round-trip through dotenv.parse EXACTLY or be refused: never written wrongly.
  const AWKWARD = [
    'plain', 'abc#def', '#leading', 'trailing#', 'a #b', ' lead', 'trail ', ' both ', '\ttab', 'a b',
    '"dq', "sq'", '"both\'', "'single'", '"double"', '`bt`', 'a"b\'c', 'a"b\'c`d',
    'a\\nb', 'back\\slash', 'C:\\path\\x', 'a\\', '\\n', '$HOME', '${X}', 'a=b', 'k: v', '', 'x'.repeat(300),
    ' "\'`#',            // cannot be carried by any form
    '"\'`#x',            // cannot be carried by any form
  ];

  test('round-trip table: dotenv reads back the same value, or the write is refused', () => {
    let written = 0; let refused = 0;
    for (const v of AWKWARD) {
      let text;
      try { ({ text } = applyEnvSetting('A=1\n', 'K', v)); } catch (e) {
        refused += 1;
        assert.ok(!String(e.message).includes(v) || v.length < 2, 'error must not echo the value');
        continue;
      }
      written += 1;
      const got = dotenv.parse(text);
      assert.equal(got.K, v, `value ${JSON.stringify(v)} read back as ${JSON.stringify(got.K)}`);
      assert.equal(got.A, '1');
    }
    assert.ok(written >= 25, `expected most values writable, wrote ${written}`);
    assert.ok(refused >= 1, 'control: at least one value must be refused, or the refusal branch is untested');
  });

  // The ONLY values in the table that no dotenv form can carry (all three quote kinds
  // plus an edge/`#` blocker). Every other value must be written, never refused.
  const MUST_REFUSE = new Set([' "\'`#', '"\'`#x']);

  test('replacing an existing (export) line: exactly MUST_REFUSE is refused, all else round-trips', () => {
    for (const v of AWKWARD) {
      if (MUST_REFUSE.has(v)) {
        assert.throws(() => applyEnvSetting('export K=old\n', 'K', v), /cannot be written so that dotenv reads it back/, JSON.stringify(v));
        continue;
      }
      const { text } = applyEnvSetting('export K=old\n', 'K', v);
      assert.equal(dotenv.parse(text).K, v, JSON.stringify(v));
    }
  });

  test('the insert table has the same refuse set', () => {
    for (const v of AWKWARD) {
      if (MUST_REFUSE.has(v)) { assert.throws(() => applyEnvSetting('A=1\n', 'K', v), TypeError); continue; }
      assert.equal(dotenv.parse(applyEnvSetting('A=1\n', 'K', v).text).K, v, JSON.stringify(v));
    }
  });

  test('`abc#def` is not written bare (dotenv would read `abc`)', () => {
    const { text } = applyEnvSetting('', 'K', 'abc#def');
    assert.equal(dotenv.parse(text).K, 'abc#def');
  });

  test('previously-safe values are still written bare, byte for byte', () => {
    assert.equal(applyEnvSetting('', 'K', 'a-b_c.d/e:f=g').text, 'K=a-b_c.d/e:f=g\n');
    assert.equal(applyEnvSetting('A=1\n', 'K', 'a b').text, 'A=1\n\nK=a b\n');
  });

  test('an unrepresentable value is refused with a clear error that does not print it', () => {
    const secret = ` "s3cr3t'\`#`;
    let err;
    try { applyEnvSetting('A=1\n', 'K', secret); } catch (e) { err = e; }
    assert.ok(err, 'must throw');
    assert.match(err.message, /cannot be written so that dotenv reads it back/);
    assert.match(err.message, /\bK\b/);
    assert.ok(!err.message.includes('s3cr3t'), 'the value must not appear in the error');
  });

  test('the line-break refusal no longer echoes the value either', () => {
    let err;
    try { applyEnvSetting('', 'K', 'tok-en\nX=1'); } catch (e) { err = e; }
    assert.match(err.message, /must not contain a line break/);
    assert.ok(!err.message.includes('tok-en'));
  });

  test('a key dotenv could not read is refused', () => {
    assert.throws(() => applyEnvSetting('', 'BAD KEY', 'v'), /not a name dotenv can read/);
  });

  test('a malformed quote earlier in the file does not stop an edit dotenv reads correctly', () => {
    const { text } = applyEnvSetting('A="open\nK=old\nB="close"\n', 'K', 'new');
    assert.equal(text, 'A="open\nK=new\nB="close"\n');
    assert.equal(dotenv.parse(text).K, 'new');
  });

  test('a trailing backslash never hides the closing quote from a later line', () => {
    // `K=" abc\"` reads back alone, but a quote on any later line would pair with it.
    assert.throws(() => applyEnvSetting('', 'K', ' abc\\'), /cannot be written/);
    assert.equal(applyEnvSetting('', 'K', 'abc\\').text, 'K=abc\\\n');
  });

  test('removing a key behind a lone-CR line break is refused, not reported as nothing to do', () => {
    assert.throws(() => applyEnvSetting('A=1\rexport K=old\r', 'K', null), /line was not found/);
  });

  test('untouched lines stay byte for byte (comments, blanks, CRLF) when a quoted value is written', () => {
    const start = '# top\r\n\r\nA=1 # keep\r\nexport K=old\r\n';
    const { text } = applyEnvSetting(start, 'K', 'a#b');
    assert.equal(text, '# top\r\n\r\nA=1 # keep\r\nexport K="a#b"\r\n');
  });
});

describe('resolveEnvValue — fileValue is what dotenv reads', () => {
  const KEY = '__ENV_SETTING_TEST_KEY__';
  test('quotes are stripped: KEY="x" equals x', () => {
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}="x"\n` }).fileValue, 'x');
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}='x'\n` }).fileValue, 'x');
  });
  test('inline comments are dropped; quoted # is kept', () => {
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}=x # note\n` }).fileValue, 'x');
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}="x # kept" # note\n` }).fileValue, 'x # kept');
  });
  test('`export KEY=` is read, last assignment wins', () => {
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}=a\nexport ${KEY}=b\n` }).fileValue, 'b');
  });
  test('write then resolve returns the written value for every awkward value that can be written', () => {
    for (const v of ['abc#def', ' lead', 'trail ', '"q', "'q'", 'a\\nb', 'p w']) {
      const { text } = applyEnvSetting('', KEY, v);
      assert.equal(resolveEnvValue(KEY, { envFileText: text }).fileValue, v, JSON.stringify(v));
    }
  });
  test('absent key is still null; empty value is empty string', () => {
    assert.equal(resolveEnvValue(KEY, { envFileText: 'OTHER=1\n' }).fileValue, null);
    assert.equal(resolveEnvValue(KEY, { envFileText: `${KEY}=\n` }).fileValue, '');
  });
});

const LEAK = ['sk-verysecret', 'S3CR3T', 'secret', 'winner'];
const noLeak = (e, ...vals) => {
  for (const x of [...LEAK.slice(0, 2), ...vals]) assert.ok(!String(e.message).includes(x), `error leaked ${x}: ${e.message}`);
  return true;
};

describe('applyEnvSetting — never changes another key (dotenv judges which lines are real)', () => {
  test('a K-looking line inside A\'s multi-line value is ignored: set appends a real K, A is untouched', () => {
    const SPAN = 'A="before\nexport K=old\nafter"\nK=old2\n';
    assert.equal(applyEnvSetting(SPAN, 'K', 'new').text, 'A="before\nexport K=old\nafter"\nK=new\n');
  });
  test('remove K leaves A untouched', () => {
    assert.equal(applyEnvSetting('A="before\nexport K=old\nafter"\nK=old2\n', 'K', null).text, 'A="before\nexport K=old\nafter"\n');
  });
  test('H2: a later duplicate of A shadows the first; the embedded `export K=` line is still not touched', () => {
    const t = 'A="hello\nexport K=secret\nworld"\nA=winner\nK=old\n';
    assert.equal(applyEnvSetting(t, 'K', 'new').text, 'A="hello\nexport K=secret\nworld"\nA=winner\nK=new\n');
  });
  test('H3: shadowed duplicate A keeps its embedded `K=secret` line', () => {
    const t = 'A="before\nK=secret\nafter"\nA=winning\nK=old\n';
    assert.equal(applyEnvSetting(t, 'K', 'new').text, 'A="before\nK=secret\nafter"\nA=winning\nK=new\n');
  });
  test('H4: setting K to `#` leaves A untouched and appends a real K', () => {
    const t = 'A="prefix\nK=old\nS3CR3T=value\nend"\n';
    const r = applyEnvSetting(t, 'K', '#').text;
    assert.equal(r, 'A="prefix\nK=old\nS3CR3T=value\nend"\n\nK="#"\n');
    assert.equal(dotenv.parse(r).A, dotenv.parse(t).A);
  });
  test('H1: the current value of K spans several lines: refused, error names neither the continuation nor a value', () => {
    const t = 'K="start\nsk-verysecret=abc\nend"\n';
    assert.throws(() => applyEnvSetting(t, 'K', 'new'), (e) => /spans several lines; edit it by hand/.test(e.message) && noLeak(e, 'new'));
    assert.throws(() => applyEnvSetting(t, 'K', null), /spans several lines/);
  });
  test('a multi-line K that is a SHADOWED duplicate is refused too (every real match is checked)', () => {
    assert.throws(() => applyEnvSetting('K="a\nb"\nK=2\n', 'K', 'new'), /spans several lines/);
  });
  test('real duplicates still collapse; a K inside a span between them is left alone', () => {
    assert.equal(applyEnvSetting('K=1\nA="x\nK=2\ny"\nexport K=3\n', 'K', 'z').text, 'A="x\nK=2\ny"\nexport K=z\n');
  });
  test('the final guard error counts other keys, never names them', () => {
    // The quote in K's new value closes A's open one, so A would swallow S3CR3T and K.
    assert.throws(() => applyEnvSetting('A="open\nS3CR3T=1\n', 'K', 'x"'),
      (e) => /would change \d+ other key\(s\)/.test(e.message) && noLeak(e));
  });
  test('a file with no such span still edits normally (control)', () => {
    const { text } = applyEnvSetting('A="multi\nline"\nK=old\n', 'K', 'new');
    assert.equal(text, 'A="multi\nline"\nK=new\n');
  });
  test('a value opening with a quote is never written bare', () => {
    for (const v of [`"foo'bar`, `'x`, '`y']) {
      const t = applyEnvSetting('', 'K', v).text;
      assert.ok(!t.startsWith(`K=${v}`) || /^K=(["'`]).*\1\n$/s.test(t), JSON.stringify(t));
      assert.equal(dotenv.parse(t).K, v);
    }
  });
});

describe('applyEnvSetting — property: awkward values side by side', () => {
  const VALS = ['plain', 'abc#def', ' lead', 'trail ', '"q', "'q", '`q', `"foo'bar`, `abc'foo"`, `"a"b'`, "it's",
    'a\\b', 'a\\nb', '', 'a b', '$X', ' "\'`#'];
  const UNREP = new Set([' "\'`#']);
  test('every pair: representable values always write and read back; only unrepresentable ones are refused (specific error)', () => {
    let refused = 0;
    for (const v1 of VALS) for (const v2 of VALS) {
      for (const [k1, k2] of [['A', 'B'], ['B', 'A']]) {
        const run = () => applyEnvSetting(applyEnvSetting('', k1, v1).text, k2, v2).text;
        if (UNREP.has(v1) || UNREP.has(v2)) {
          assert.throws(run, (e) => e instanceof TypeError && /cannot be written so that dotenv reads it back/.test(e.message), JSON.stringify([v1, v2]));
          refused += 1; continue;
        }
        const got = dotenv.parse(run());
        assert.equal(got[k1], v1, `${JSON.stringify([v1, v2])} k1`);
        assert.equal(got[k2], v2, `${JSON.stringify([v1, v2])} k2`);
      }
    }
    assert.ok(refused > 0, 'control: refusal branch exercised');
  });
});
