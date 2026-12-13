/** Fake reader/runner for the dashboard home-section suites. Each suite keeps its own envelopes. */
import path from 'node:path';

/** Which envelope a reader invocation is asking for. */
export const homeReaderOf = ({ script, args }) => (path.basename(script) === 'debt-reconcile.mjs' ? 'debt'
  : args[0] === 'list-unlocked-fixes' ? 'q1' : args[0] === 'list-unremediated-acceptances' ? 'q2'
    : args[0] === 'final-review-pending' ? 'q3' : 'upstream');

/** A reader runner that answers each invocation from `envelopes`. */
export const okRunWith = (envelopes) => async (a) => ({ exitCode: 0, stdout: JSON.stringify(envelopes[homeReaderOf(a)]), aborted: false });

/** `HOME_OPTS`-style factory: `collectHome` options over `run`, `extra` last. */
export const homeOptionsFor = (run) => (extra = {}) => ({
  run, repo: 'owner/repo', plans: { active: [], completed: [] }, skills: new Array(17).fill({}), isSource: false, now: new Date('2026-10-06T12:00:00Z'), ...extra,
});
