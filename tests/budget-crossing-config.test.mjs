import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfig, readCeilings, measureSize, membersOf, resolveEvidenceKey, extensionOf,
} from '../scripts/lib/budget-crossing/config.mjs';

const VALID = {
  budgets: [
    { id: 'file-size', file: '.file-size-baseline.json', ceilings: '/files', unit: 'lines', members: { kind: 'path' } },
    { id: 'domains', file: 'b.json', ceilings: '/budgets', unit: 'lines',
      members: { kind: 'globs', globs: { shared: ['src/shared/**'], feat: ['src/feat/**'] } } },
  ],
};

test('parseConfig applies defaults and accepts a valid config', () => {
  const r = parseConfig(JSON.stringify(VALID));
  assert.equal(r.ok, true);
  assert.equal(r.config.windowDays, 30);
  assert.equal(r.config.nearCeilingPct, 90);
  assert.equal(r.config.timeLimitMs, 30000);
});

test('parseConfig refuses unknown keys, bad JSON and duplicate budget ids', () => {
  assert.equal(parseConfig('{').ok, false);
  assert.equal(parseConfig(JSON.stringify({ ...VALID, extra: 1 })).ok, false);
  const dup = { budgets: [VALID.budgets[0], { ...VALID.budgets[0] }] };
  const r = parseConfig(JSON.stringify(dup));
  assert.equal(r.ok, false);
  assert.match(r.reason, /duplicate budget id/);
});

test('readCeilings follows a JSON pointer to a {key: number} map, else throws', () => {
  assert.deepEqual(readCeilings({ files: { a: 10 } }, '/files'), { a: 10 });
  assert.deepEqual(readCeilings({ x: { 'a/b': { c: 3 } } }, '/x/a~1b'), { c: 3 });
  assert.throws(() => readCeilings({ files: { a: 'ten' } }, '/files'), /not a number/);
  assert.throws(() => readCeilings({}, '/files'), /no map at/);
});

test('measureSize: lines match file-size-ratchet (split on \\n), chars fold CRLF', () => {
  assert.equal(measureSize(Buffer.from('a\nb\n'), 'lines'), 3);
  assert.equal(measureSize(Buffer.from('a\r\nb'), 'chars'), 3);
  assert.equal(measureSize(null, 'lines'), 0);
});

test('inherited property names are never a map or a member rule', () => {
  assert.throws(() => readCeilings({ files: { a: 1 } }, '/files/__proto__'), /no map at/);
  assert.throws(() => readCeilings({}, '/constructor'), /no map at/);
  assert.equal(membersOf(VALID.budgets[1], 'constructor', ['src/shared/a.mjs']), null);
});

test('membersOf: path kind is the key itself, globs kind filters the file list', () => {
  const files = ['src/shared/a.mjs', 'src/feat/b.mjs', 'other.mjs', 'scripts/x.mjs'];
  assert.deepEqual(membersOf(VALID.budgets[0], 'scripts/x.mjs', files), ['scripts/x.mjs']);
  assert.deepEqual(membersOf(VALID.budgets[0], 'gone.mjs', files), []);
  assert.deepEqual(membersOf(VALID.budgets[1], 'shared', files), ['src/shared/a.mjs']);
  assert.equal(membersOf(VALID.budgets[1], 'undeclared', files), null);
});

test('resolveEvidenceKey: qualified always, bare only when unique, ambiguity refused', () => {
  const cfg = parseConfig(JSON.stringify({ budgets: [
    { id: 'a', file: 'a.json', ceilings: '/m', unit: 'lines', members: { kind: 'path' } },
    { id: 'b', file: 'b.json', ceilings: '/m', unit: 'lines', members: { kind: 'path' } },
  ] })).config;
  const keys = [{ budgetId: 'a', key: 'x.mjs' }, { budgetId: 'b', key: 'x.mjs' }, { budgetId: 'b', key: 'y.mjs' }];
  assert.deepEqual(resolveEvidenceKey('a/x.mjs', cfg, keys), { budgetId: 'a', key: 'x.mjs' });
  assert.deepEqual(resolveEvidenceKey('y.mjs', cfg, keys), { budgetId: 'b', key: 'y.mjs' });
  assert.deepEqual(resolveEvidenceKey('x.mjs', cfg, keys), { ambiguous: true });
  assert.deepEqual(resolveEvidenceKey('z.mjs', cfg, keys), { unknown: true });
});

test('extensionOf', () => {
  assert.equal(extensionOf('a/b.test.mjs'), '.mjs');
  assert.equal(extensionOf('Makefile'), '');
});
