/** Shared fixtures for the debt-ledger-migrate CLI suites. */

/** A complete debt-ledger entry for `topicId`; `overrides` wins. */
export function makeEntry(topicId, overrides = {}) {
  return {
    source: 'debt',
    topicId,
    semanticHash: `h-${topicId}`,
    severity: 'MEDIUM',
    category: 'test',
    section: `src/${topicId}.js:1`,
    detailSnapshot: `details for ${topicId}`,
    affectedFiles: [`src/${topicId}.js`],
    affectedPrinciples: [],
    pass: 'backend',
    deferredReason: 'out-of-scope',
    deferredAt: '2026-10-01T10:00:00.000Z',
    deferredRun: 'r1',
    deferredRationale: `a sufficiently long rationale string for ${topicId}`,
    contentAliases: [],
    sensitive: false,
    classificationUnavailableReason: 'not-provided-by-capture-source',
    ...overrides,
  };
}

/** Commit everything, force-adding the (ignored) ledger. `git` is the suite's runner. */
export function commitLedger(git, message) {
  git(['add', '-A']);
  git(['add', '-f', '.audit/tech-debt.json']);
  git(['commit', '-q', '-m', message]);
}
