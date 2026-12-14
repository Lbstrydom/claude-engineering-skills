/**
 * Drift-only ratchet: no new local copy of a test helper consolidated in
 * tests/helpers/fixtures.mjs. Baseline: .test-helper-dup-baseline.json.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consolidatedHelpers, findCopies, listTestFiles, topLevelConsts, SECTION_MARKER } from '../scripts/lib/test-helper-dups.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(REPO, 'tests/helpers/fixtures.mjs');
// Helpers whose answer is a standard-library import, not a fixtures.mjs export.
const STDLIB = topLevelConsts("const stdlibSleep = (ms) => new Promise((r) => setTimeout(r, ms));");
const helpers = [...consolidatedHelpers(fs.readFileSync(FIXTURES, 'utf8')), ...STDLIB];

describe('test-helper duplication ratchet', () => {
  it('reads a non-trivial consolidated set (not vacuous)', () => {
    assert.ok(helpers.length >= 15, `only ${helpers.length} consolidated helpers parsed`);
  });

  it('positive control: a renamed local copy is detected', () => {
    const iso = helpers.find((h) => h.name === 'isoOfMs');
    assert.ok(iso, 'isoOfMs missing from the consolidated section');
    const found = findCopies(`import x from 'y';\nconst myIso = (ms) => new Date(ms).toISOString();\n`, helpers);
    assert.deepEqual(found.map((f) => [f.name, f.helper]), [['myIso', 'isoOfMs']]);
  });

  it('positive control: formatting never hides a copy', () => {
    const forms = [
      'const a=(ms)=>new Date(ms).toISOString();',
      'const b = ms => new Date( ms ).toISOString()\nconst other = 1\n',
      'export const c = (ms) => new Date(ms).toISOString(); // why',
      'const open = /[(]/;\nconst d = (ms) => new Date(ms).toISOString();\nconst close = /[)]/;',
    ];
    assert.deepEqual(forms.map((f) => findCopies(f, helpers).map((c) => c.helper)), forms.map(() => ['isoOfMs']));
  });

  it('a re-declared promise sleep is caught; a different one is not', () => {
    const found = findCopies('const wait = ms => new Promise((r) => setTimeout(r, ms));', helpers);
    assert.deepEqual(found.map((f) => f.helper), ['stdlibSleep']);
    assert.deepEqual(findCopies('const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref());', helpers), []);
  });

  it('negative control: declaration-shaped text in a comment or string is not code', () => {
    const src = '/*\nconst a = (ms) => new Date(ms).toISOString();\n*/\nconst t = `\nconst b = (ms) => new Date(ms).toISOString();\n`;\n';
    assert.deepEqual(findCopies(src, helpers), []);
  });

  it('negative control: whitespace inside a string literal is behaviour, not formatting', () => {
    const own = topLevelConsts("const h = () => 'a b and more text';");
    assert.equal(findCopies("const x = () => 'a b and more text';", own).length, 1);
    assert.deepEqual(findCopies("const x = () => 'a  b and more text';", own), []);
  });

  it('the governed set is the exported consts, however short, and no private one', () => {
    const fixtures = `// ${SECTION_MARKER}\nconst prefix = 'shared-test-prefix-value';\nexport const inc = (x) => x + 1;\n`;
    assert.deepEqual(consolidatedHelpers(fixtures).map((h) => h.name), ['inc']);
  });

  it('a file that does not parse fails loudly instead of passing unread', () => {
    assert.throws(() => findCopies('const = ;', helpers));
  });

  it('negative control: a behavioural variant is not flagged', () => {
    assert.deepEqual(findCopies(`const iso = (ms) => new Date(ms + 1).toISOString();\n`, helpers), []);
  });

  it('no un-baselined local copy exists under tests/, and no baseline entry is stale', () => {
    const baseline = JSON.parse(fs.readFileSync(path.join(REPO, '.test-helper-dup-baseline.json'), 'utf8'));
    const tolerated = new Set(baseline.tolerated);
    const seen = new Set();
    const fresh = [];
    for (const rel of listTestFiles(REPO)) {
      if (rel === 'tests/helpers/fixtures.mjs') continue;
      for (const c of findCopies(fs.readFileSync(path.join(REPO, rel), 'utf8'), helpers)) {
        const key = `${rel}:${c.name}`;
        seen.add(key);
        if (!tolerated.has(key)) fresh.push(`${key} duplicates ${c.helper} — import it instead (fixtures.mjs; stdlibSleep: node:timers/promises)`);
      }
    }
    const stale = [...tolerated].filter((k) => !seen.has(k));
    assert.deepEqual(fresh, [], 'new local copies of consolidated helpers');
    assert.deepEqual(stale, [], 'stale baseline entries: remove them from .test-helper-dup-baseline.json');
  });
});
