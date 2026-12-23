/**
 * @fileoverview Tier-1 tests for the winning-declaration cascade resolver (GPT-R2-H2).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProvenance, declarationUsesToken } from '../scripts/lib/visual/provenance-resolver.mjs';

test('!important wins over a higher-specificity non-important rule', () => {
  const decls = [
    { property: 'color', value: 'var(--brand)', important: true, specificity: [0, 1, 0], sourceOrder: 1 },
    { property: 'color', value: '#ff0000', specificity: [1, 0, 0], sourceOrder: 2 },
  ];
  const r = resolveProvenance(decls, 'color');
  assert.equal(r.winningValue, 'var(--brand)');
  assert.equal(r.usesToken, true);
  assert.equal(r.varName, '--brand');
});

test('a literal that overrides a var() rule by source order is NOT absolved as tokened', () => {
  const decls = [
    { property: 'color', value: 'var(--brand)', specificity: [0, 1, 0], sourceOrder: 1 },
    { property: 'color', value: '#123456', specificity: [0, 1, 0], sourceOrder: 2 },
  ];
  assert.equal(declarationUsesToken(decls, 'color'), false, 'winning literal must not count as token usage');
});

test('higher specificity wins when importance + layer are equal', () => {
  const decls = [
    { property: 'background-color', value: '#aaa', specificity: [0, 1, 0], sourceOrder: 5 },
    { property: 'background-color', value: 'var(--bg)', specificity: [0, 2, 0], sourceOrder: 1 },
  ];
  assert.equal(resolveProvenance(decls, 'background-color').usesToken, true);
});

test('shorthand `margin` expands to the audited longhand', () => {
  const decls = [{ property: 'margin', value: 'var(--space-2)', specificity: [0, 1, 0], sourceOrder: 1 }];
  const r = resolveProvenance(decls, 'margin-top');
  assert.ok(r && r.usesToken);
});

test('no declaration for the property → null', () => {
  assert.equal(resolveProvenance([{ property: 'color', value: 'red' }], 'font-size'), null);
});

test('border-radius: var() is the winner for a corner, not the blank longhand CDP lists beside it', () => {
  const decls = [
    { property: 'border-radius', value: 'var(--r)', specificity: [0, 1, 0], sourceOrder: 1 },
    { property: 'border-top-left-radius', value: '', specificity: [0, 1, 0], sourceOrder: 1 },
  ];
  assert.equal(resolveProvenance(decls, 'border-top-left-radius').varName, '--r');
});

test('a multi-value shorthand gives each side its own component', () => {
  const v = (property, value, longhand) => resolveProvenance([{ property, value }], longhand);
  assert.equal(v('border-radius', 'var(--r) 4px', 'border-top-left-radius').varName, '--r');
  assert.equal(v('border-radius', 'var(--r) 4px', 'border-top-right-radius').winningValue, '4px');
  assert.equal(v('border-radius', '1px 2px / 3px var(--v)', 'border-bottom-left-radius').winningValue, '2px / var(--v)');
  assert.equal(v('border-radius', 'var(--r) /* note */ 4px', 'border-top-right-radius').winningValue, '4px');
  assert.equal(v('margin', '1px 2px 3px', 'margin-left').winningValue, '2px');
  assert.equal(v('padding', '0 calc(1px + 2px)', 'padding-right').winningValue, 'calc(1px + 2px)');
  assert.equal(v('border-color', 'red var(--c)', 'border-top-color').usesToken, false);
});

test('within one rule the later declaration wins', () => {
  const at = (property, value) => ({ property, value, specificity: [0, 1, 0], sourceOrder: 1 });
  assert.equal(declarationUsesToken([at('margin', '8px'), at('margin-top', 'var(--s)')], 'margin-top'), true);
  assert.equal(declarationUsesToken([at('margin-top', 'var(--s)'), at('margin', '8px')], 'margin-top'), false);
});

test('an author declaration beats a more specific user-agent one, and !important reverses that', () => {
  const decls = (important) => [
    { property: 'margin-top', value: '8px', specificity: [0, 0, 1], sourceOrder: 0, origin: 'user-agent', important },
    { property: 'margin-top', value: '0', specificity: [0, 0, 0], sourceOrder: 1, origin: 'author', important },
  ];
  assert.equal(resolveProvenance(decls(false), 'margin-top').origin, 'author');
  assert.equal(resolveProvenance(decls(true), 'margin-top').origin, 'user-agent');
});

test('a later layer wins; !important reverses the layers; an inline style beats both', () => {
  const layered = (important) => [
    { property: 'color', value: 'red', specificity: [1, 0, 0], sourceOrder: 1, layerOrder: 1, origin: 'author', important },
    { property: 'color', value: 'blue', specificity: [0, 0, 1], sourceOrder: 2, layerOrder: 2, origin: 'author', important },
  ];
  assert.equal(resolveProvenance(layered(false), 'color').winningValue, 'blue');
  assert.equal(resolveProvenance(layered(true), 'color').winningValue, 'red');
  const inline = (important) => ({ property: 'color', value: 'green', specificity: [1, 0, 0], sourceOrder: 9, layerOrder: 0, origin: 'author', inline: true, important });
  assert.equal(resolveProvenance([...layered(false), inline(false)], 'color').winningValue, 'green');
  assert.equal(resolveProvenance([...layered(true), inline(true)], 'color').winningValue, 'green');
});
