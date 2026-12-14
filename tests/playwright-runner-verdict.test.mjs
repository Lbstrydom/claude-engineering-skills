import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { flattenReport, mapCriteriaToItems, criterionVerdict } from '../scripts/lib/playwright-runner.mjs';

const criteria = [{ hash: 'h1', severity: 'P0', category: 'x', description: 'd' }];
const report = (tests) => ({ suites: [{ file: 'a.spec.js', specs: tests.map((t, i) => ({ title: `t${i}`, tests: [{ annotations: [{ type: 'criterion_hash', description: 'h1' }], ...t }] })) }] });
const item = (...tests) => mapCriteriaToItems(criteria, flattenReport(report(tests))).items[0];
const failed = (message, extra = {}) => ({ results: [{ status: 'failed', error: { message } }], ...extra });
const passed = { results: [{ status: 'passed' }] };

describe('criterion verdict', () => {
  it('fixed needs a real pass, and marks a flaky one', () => {
    assert.equal(item(passed).verdict, 'fixed');
    const flaky = item({ results: [{ status: 'failed' }, { status: 'passed' }] });
    assert.deepEqual([flaky.verdict, flaky.flaky], ['fixed', true]);
  });

  it('still_broken only when an assertion did not hold, and it wins over other outcomes', () => {
    const assertion = failed('Error: \u001b[2mexpect(\u001b[22mlocator).toBeVisible() failed');
    assert.equal(item(assertion).verdict, 'still_broken');
    assert.equal(item(passed, assertion).verdict, 'still_broken');
    assert.equal(item({ results: [{ status: 'failed', error: { message: 'x', matcherResult: {} } }] }).verdict, 'still_broken');
  });

  it('everything that did not establish the criterion is inconclusive', () => {
    assert.equal(item(failed('page.goto: net::ERR_CONNECTION_REFUSED')).verdict, 'inconclusive');
    assert.equal(item(failed('Error: page.goto: closed\n\n> 12 |   await expect(page).toHaveTitle(/x/)')).verdict, 'inconclusive');
    assert.equal(item({ results: [{ status: 'skipped' }] }).verdict, 'inconclusive');
    assert.equal(item({ results: [{ status: 'timedOut' }] }).verdict, 'inconclusive');
    assert.equal(item({ expectedStatus: 'failed', ...failed('expect(x).toBe(1)') }).verdict, 'inconclusive');
    assert.equal(item({ expectedStatus: 'failed', ...passed }).verdict, 'inconclusive');
    assert.equal(mapCriteriaToItems(criteria, []).items[0].verdict, 'inconclusive');
    assert.equal(criterionVerdict({}), 'inconclusive');
  });
});
