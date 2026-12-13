import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripComments } from '../scripts/lib/strip-comments.mjs';

const kept = (src) => stripComments(src);

test('a quote inside a regex literal does not open a string, wherever the regex stands', () => {
  for (const src of ["const re = /\"/; // guard(\n", "if (ok) /'/.test(s); // guard(\n", "const x = {} / 2; // guard(\n"]) {
    assert.equal(kept(src).includes('guard('), false, src);
  }
});

test('a comment opener inside a string survives a preceding quoting regex or template interpolation', () => {
  assert.match(kept("if (ok) /'/.test(s);\nconst begin = '/*';\nemit(env);\n// */\n"), /emit\(env\)/);
  assert.match(kept("const t = `${ /* ` */ 1 } /*`;\nemit(env);\n// */\n"), /emit\(env\)/);
});

test('a removed block comment keeps its newlines', () => {
  assert.equal(kept('a();/* 1\n2\n3 */\nb();').split('\n').length, 4);
});

test('source that cannot be parsed is refused, not returned as if stripped', () => {
  assert.throws(() => stripComments("const a = 'unterminated;\n"));
});
