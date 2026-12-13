/** Characterisation of the fleet helpers consolidated in scripts/lib/fleet/format.mjs (drift burndown Phase 7): values the removed copies returned. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { short, plural, toMs, iso, nowIso, ageText } from '../scripts/lib/fleet/format.mjs';

describe('fleet format helpers', () => {
  it('short', () => {
    assert.equal(short('abcdef0123456789'), 'abcdef012345');
    assert.equal(short('abc'), 'abc');
    assert.equal(short(undefined), '?');
    assert.equal(short(null), '?');
    assert.equal(short(1234567890123), '123456789012');
  });
  it('plural', () => {
    assert.equal(plural(1, 'run'), '1 run');
    assert.equal(plural(0, 'run'), '0 runs');
    assert.equal(plural(2, 'branch', 'branches'), '2 branches');
  });
  it('toMs and iso accept a Date, a number, or default to now', () => {
    assert.equal(toMs(new Date(5)), 5);
    assert.equal(toMs(7), 7);
    assert.ok(Math.abs(toMs() - Date.now()) < 1000);
    assert.equal(iso(0), '1970-01-01T00:00:00.000Z');
    assert.equal(iso(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03:04:05.000Z');
  });
  it('nowIso is an ISO UTC string close to now', () => {
    const before = Date.now();
    const s = nowIso();
    const after = Date.now();
    assert.match(s, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.ok(Date.parse(s) >= before && Date.parse(s) <= after);
  });
  it('ageText boundaries: 1m floor, minutes under 90, hours after', () => {
    assert.equal(ageText(0), '1m');
    assert.equal(ageText(60_000), '1m');
    assert.equal(ageText(89 * 60_000), '89m');
    assert.equal(ageText(90 * 60_000), '2h');
    assert.equal(ageText(5 * 3_600_000), '5h');
  });
});
