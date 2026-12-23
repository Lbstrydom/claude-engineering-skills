/**
 * @fileoverview Theme-safety PIECE 1a — the static "styled the box, forgot the
 * text" lint. Pure (no browser). Advisory / report-only.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lintInteractiveColor } from '../scripts/lib/visual/interactive-color-lint.mjs';

const src = (content, p = 'a.css') => [{ path: p, content }];

describe('lintInteractiveColor', () => {
  it('flags a control that sets background but not color', () => {
    const f = lintInteractiveColor(src('button { background: #fff; }'));
    assert.equal(f.length, 1);
    assert.equal(f[0].class, 'interactive_color_unset');
    assert.equal(f[0].gateEligible, false); // advisory v1
    assert.match(f[0].evidence[0], /a\.css/);
  });

  it('flags a .btn that sets a visible border but not color', () => {
    assert.equal(lintInteractiveColor(src('.btn { border: 1px solid; }')).length, 1);
  });

  it('does NOT flag when color is set in the same rule', () => {
    assert.equal(lintInteractiveColor(src('button { background:#fff; color:#333; }')).length, 0);
  });

  it('does NOT flag when a COMPANION rule sets color', () => {
    assert.equal(lintInteractiveColor(src('button{background:#fff} button{color:#333}')).length, 0);
  });

  it('does NOT flag a non-control selector, or a control with no box', () => {
    assert.equal(lintInteractiveColor(src('div { background:#fff; }')).length, 0, 'not a control');
    assert.equal(lintInteractiveColor(src('button { color:#333; }')).length, 0, 'no box');
    assert.equal(lintInteractiveColor(src('button { border-radius: 4px; }')).length, 0, 'border-radius is not a box border');
  });

  it('handles grouped selectors', () => {
    const f = lintInteractiveColor(src('button, .btn { background:#fff; }'));
    assert.equal(f.length, 2); // both sub-selectors flagged
  });

  it('a border shorthand with a transparent/none/0 token is NOT a visible box (M1/L1)', () => {
    assert.equal(lintInteractiveColor(src('.btn { border: 1px solid transparent; }')).length, 0);
    assert.equal(lintInteractiveColor(src('button { border: 0 solid red; }')).length, 0);
    assert.equal(lintInteractiveColor(src('button { border: 1px none red; }')).length, 0);
    assert.equal(lintInteractiveColor(src('.btn { border: 1px solid #333; }')).length, 1, 'a real border IS a box');
  });

  it('empty / unreadable sources → no findings, no throw', () => {
    assert.deepEqual(lintInteractiveColor([]), []);
    assert.deepEqual(lintInteractiveColor(null), []);
  });
});

describe('lintInteractiveColor — opaque colors, comments and !important', () => {
  const flagged = (css) => lintInteractiveColor(src(css)).length;
  it('an opaque color whose last channel is 0 is a visible box', () => {
    assert.equal(flagged('input { background: rgb(0,0,0); }'), 1);
    assert.equal(flagged('input { background: rgb(255, 255, 0); }'), 1);
    assert.equal(flagged('input { background: rgb(255 255 0); }'), 1);
  });
  it('a zero alpha is still an invisible box, in every spelling', () => {
    for (const v of ['rgba(1,2,3,0)', 'rgba(1, 2, 3, 0.0)', 'rgb(1 2 3 / 0)', 'rgb(1 2 3 / 0%)', 'rgb(1,2,3,0)']) {
      assert.equal(flagged(`input { background: ${v}; }`), 0, v);
    }
  });
  it('a zero alpha beside other shorthand parts is still invisible', () => {
    assert.equal(flagged('button { background: rgb(0 0 0 / 0) no-repeat; }'), 0);
  });
  it('a zero-alpha color does not hide a background image', () => {
    assert.equal(flagged('button { background: url(hero.png) rgb(0 0 0 / 0); }'), 1);
  });
  it('a comment opener inside a string opens no comment', () => {
    assert.equal(flagged('button { --icon: "/*"; background: red; } /* note */'), 1);
  });
  it('!important does not make an invisible value visible', () => {
    assert.equal(flagged('button { background: none !important; }'), 0);
    assert.equal(flagged('button { border: 0!important; }'), 0);
  });
  it('a comment inside a rule does not hide its color declaration', () => {
    assert.equal(flagged('button { background: #fff; /* text */ color: #000; }'), 0);
  });
  it('a comment before a rule does not break companion matching', () => {
    assert.equal(flagged('/* box */ button { background: #fff; }\nbutton { color: #000; }'), 0);
  });
});
