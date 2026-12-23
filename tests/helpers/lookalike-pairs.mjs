/** A look-alike pair as the detector hands it to the review stage, for tests that need no real parsing. */
export function fakeSymbol(over = {}) {
  return {
    path: 'src/a.mjs', name: 'foo', kind: 'function', startLine: 1, endLine: 8, tokenCount: 40,
    excerpt: 'function foo(a) {\n  return a + 1;\n}', ...over,
  };
}

export function fakePair(over = {}) {
  const { a, b, ...rest } = over;
  return {
    id: 'dup-synth1',
    a: fakeSymbol(a), b: fakeSymbol({ path: 'src/b.mjs', name: 'bar', ...b }),
    shape: 0.9, words: 0.8, name: 0.1, overlap: 0.9, identical: false, pairClass: 'production', diverged: false,
    ...rest,
  };
}

/**
 * What the detector hands the pass when it found one look-alike pair. Both sides name the same real file: the review's path
 * gate resolves real files, and the callers test the wiring, not the matcher.
 */
export function syntheticDuplicationReport(file) {
  return { state: 'findings', deterministicFindings: [], pairs: [fakePair({ a: { path: file }, b: { path: file } })], coverage: null };
}
