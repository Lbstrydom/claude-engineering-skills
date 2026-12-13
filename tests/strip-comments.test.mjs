import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripComments } from '../scripts/lib/strip-comments.mjs';

test('a quote inside a regex literal does not open a string: the comment after it is still removed', () => {
  const out = stripComments("const re = /\"/; // assertKnownFlags(\nx();\n");
  assert.equal(out.includes('assertKnownFlags'), false);
});

test('a comment opener inside a string survives when a quoting regex precedes it', () => {
  const out = stripComments("const re = /'/;\nconst begin = '/*';\nemit(env);\n// */\n");
  assert.match(out, /emit\(env\)/);
});

test('division is not a regex, and a regex after `return` is', () => {
  assert.equal(stripComments('const a = b / c; // gone\n'), 'const a = b / c; \n');
  assert.equal(stripComments("return /[/']/.test(s); // gone\n"), "return /[/']/.test(s); \n");
});

test('a removed block comment keeps its newlines', () => {
  assert.equal(stripComments('a();/* 1\n2\n3 */\nb();').split('\n').length, 4);
});

test('a comment inside a template interpolation is removed and the template closes where it really closes', () => {
  const out = stripComments("const t = `${ /* ` */ 1 } /*`;\nemit(env);\n// */\n");
  assert.match(out, /emit\(env\)/);
  assert.equal(stripComments("`${ {a:1}.a }` // gone"), "`${ {a:1}.a }` ");
});

test('division after an object literal does not swallow the comment that follows', () => {
  assert.equal(stripComments('const x = {} / 2; // guard(').includes('guard'), false);
});
