import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfig, readCeilings, measureSize, membersOf, resolveEvidenceKey, extensionOf, parseDeclaredBy,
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

test('measureSize: newlines counts \\n bytes exactly as wc -l (lines is one more for a file ending in a newline)', () => {
  for (const [text, wc, split] of [['a\nb\n', 2, 3], ['', 0, 1], ['a', 0, 1], ['a\r\nb\r\n', 2, 3]]) {
    assert.equal(measureSize(Buffer.from(text), 'newlines'), wc, JSON.stringify(text));
    assert.equal(measureSize(Buffer.from(text), 'lines'), split, JSON.stringify(text));
  }
  assert.equal(parseConfig(JSON.stringify({ budgets: [{ ...VALID.budgets[0], unit: 'newlines' }] })).ok, true);
});

const DECL = { name: 'own-gate', by: 'scripts/own-gate.mjs', reason: 'first-match domains, verified token by token' };

test('adoptedElsewhere: exactly one of budgets or a declaration; name, by and reason all required', () => {
  assert.equal(parseConfig(JSON.stringify({ adoptedElsewhere: DECL })).ok, true);
  assert.equal(parseConfig(JSON.stringify({ adoptedElsewhere: { ...DECL, by: 'npm run budgets:check' } })).ok, true);
  for (const bad of [{}, { ...VALID, adoptedElsewhere: DECL }, { adoptedElsewhere: { ...DECL, reason: ' ' } },
    { adoptedElsewhere: { name: 'x', by: 'a.mjs' } }, { adoptedElsewhere: { ...DECL, extra: 1 } }]) {
    assert.equal(parseConfig(JSON.stringify(bad)).ok, false, JSON.stringify(bad));
  }
});

test('parseDeclaredBy: a closed grammar, npm run <script> exactly or a plain repo-relative path', () => {
  assert.deepEqual(parseDeclaredBy('npm run budgets:check'), { kind: 'npm', script: 'budgets:check' });
  assert.deepEqual(parseDeclaredBy('scripts/check-budget-raise-reasons.mjs'), { kind: 'path', path: 'scripts/check-budget-raise-reasons.mjs' });
  assert.deepEqual(parseDeclaredBy('npmx/g.mjs'), { kind: 'path', path: 'npmx/g.mjs' });
  // A malformed command never falls through to the path branch, and no path escapes the repo.
  for (const bad of ['npm', 'npm run', 'npm run a b', 'npm test', 'scripts/a b.mjs', ' scripts/a.mjs', '/etc/x',
    'C:/x', 'scripts\\x.mjs', '../x', 'a//b', './a', 'a/', 'scripts/\u001b[2Kx.mjs', 'scripts/a\u0000.mjs']) {
    assert.ok(parseDeclaredBy(bad).error, JSON.stringify(bad));
    assert.equal(parseConfig(JSON.stringify({ adoptedElsewhere: { ...DECL, by: bad } })).ok, false, JSON.stringify(bad));
  }
});
