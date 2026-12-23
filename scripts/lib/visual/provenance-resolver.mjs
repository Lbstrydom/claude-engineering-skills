/**
 * @fileoverview Resolve the WINNING declaration per audited CSS property from the
 * cascade-ordered rules CDP returns (plan §2b-F, GPT-R2-H2). `declarationUsesToken`
 * is only sound against the declaration that actually paints — not any matched rule
 * that mentions a `var()`. The resolver:
 *
 *   - expands the audited shorthands (border, margin, padding, box-shadow) into the
 *     longhands the tiers compare;
 *   - picks the winner per property by the cascade: importance and origin >
 *     inline style > cascade layer > specificity > source order;
 *   - reports whether the winning value references a token `var(--…)`.
 *
 * Pure — consumes a plain declaration list extract.mjs flattens from CDP. Tested
 * with canned fixtures (tests/visual-provenance.test.mjs).
 *
 * NOTE: CDP reports every anonymous `@layer {}` with the same empty name, so
 * sibling anonymous layers share one rank and fall through to specificity.
 * Shorthand components are counted as written, so a `var()` that expands to more
 * than one component shifts the later sides and is attributed by position only.
 *
 * @module scripts/lib/visual/provenance-resolver
 */

/** Audited shorthands → the longhands they set, in the order their values apply. */
const SHORTHAND_EXPANSIONS = {
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
  'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  // theme-safety: the `background` shorthand can set background-color — so an
  // author `background: #fff` is a candidate for the background-color winner.
  background: ['background-color'],
};

/**
 * @typedef {object} RawDeclaration
 * @property {string} property      e.g. 'color', 'border', 'box-shadow'
 * @property {string} value         raw declaration value (may contain `var(--x)`)
 * @property {boolean} [important]
 * @property {[number,number,number]} [specificity] [idCount, classCount, typeCount]
 * @property {number} [sourceOrder] position in the matched-rules list (higher = later)
 * @property {number} [layerOrder]  cascade-layer index (higher = later, unlayered highest); default 0
 * @property {'author'|'user-agent'} [origin] absent is read as author
 * @property {boolean} [inline]     from the element's own `style` attribute
 */

/**
 * Resolve provenance for a single audited property.
 * @param {RawDeclaration[]} declarations - ALL matched declarations for the node
 * @param {string} property - the audited longhand property
 * @returns {{winningValue:string, usesToken:boolean, varName:string|null}|null}
 */
export function resolveProvenance(declarations, property) {
  const candidates = expandFor(declarations, property);
  if (!candidates.length) return null;
  // Reversed first, so the stable sort leaves the LATER of two equal declarations ahead.
  const winner = candidates.slice().reverse().sort(cascadeCompare)[0];
  const varName = extractVar(winner.value);
  return { winningValue: winner.value.trim(), usesToken: varName != null, varName, origin: winner.origin ?? null };
}

/**
 * Does the winning declaration for `property` use a token var?
 * @param {RawDeclaration[]} declarations
 * @param {string} property
 * @returns {boolean}
 */
export function declarationUsesToken(declarations, property) {
  return resolveProvenance(declarations, property)?.usesToken === true;
}

/**
 * The CDP-normalized origin (`author` | `user-agent` | null) of the winning
 * declaration for `property`. `null` when no declaration sets it (→ the computed
 * value comes from inheritance or the UA on an inheriting element). Used by the
 * theme-safety runtime check: a `color` winner of origin `user-agent` (or null on
 * a form control, which the UA styles directly) = "author set no color."
 * @param {RawDeclaration[]} declarations
 * @param {string} property
 * @returns {'author'|'user-agent'|null}
 */
export function resolveWinningOrigin(declarations, property) {
  return resolveProvenance(declarations, property)?.origin ?? null;
}

/** All declarations that set `property` (directly or via an audited shorthand). */
function expandFor(declarations, property) {
  const out = [];
  for (const d of declarations || []) {
    if (!d || typeof d.property !== 'string') continue;
    // CDP lists a `var()` shorthand's longhands beside it with a blank value.
    if (String(d.value ?? '').trim() === '') continue;
    const prop = d.property.toLowerCase();
    if (prop === property) { out.push(d); continue; }
    // shorthand that expands to this longhand
    const longhands = SHORTHAND_EXPANSIONS[prop];
    if (longhands && longhands.includes(property)) {
      out.push(longhands.length === 4 ? { ...d, value: sideValue(d.value, longhands.indexOf(property)) } : d);
    }
    // `border` shorthand sets *-width/-color too — model the width/color longhands
    if (prop === 'border' && /^border-(top|right|bottom|left)-(width|color)$/.test(property)) out.push(d);
  }
  return out;
}

/**
 * The part of a one-to-four-value shorthand that sets side `i` (top, right,
 * bottom, left; for a radius, the corners clockwise from top-left). An elliptical
 * radius keeps both of its halves.
 */
function sideValue(value, i) {
  const halves = splitOutsideParens(value.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s*!important\s*$/i, ''), '/');
  return halves.map((half) => {
    const v = splitOutsideParens(half, ' ');
    if (v.length > 4) return half.trim();
    return [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]][i];
  }).join(' / ');
}

/** Split on a separator, ignoring any inside parentheses. */
function splitOutsideParens(value, separator) {
  const parts = [''];
  let depth = 0;
  for (const c of value.trim().replace(/\s+/g, ' ')) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === separator && depth === 0) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Cascade comparator: returns <0 when `a` wins over `b`. */
function cascadeCompare(a, b) {
  if (!!b.important !== !!a.important) return a.important ? -1 : 1;
  // `!important` reverses both the origin order and the layer order.
  const flip = a.important ? -1 : 1;
  const aUa = a.origin === 'user-agent';
  if (aUa !== (b.origin === 'user-agent')) return aUa ? flip : -flip;
  if (!!a.inline !== !!b.inline) return a.inline ? -1 : 1;
  const al = a.layerOrder ?? 0;
  const bl = b.layerOrder ?? 0;
  if (al !== bl) return (bl - al) * flip; // later layer wins
  const spec = compareSpecificity(a.specificity, b.specificity);
  if (spec !== 0) return spec;
  return (b.sourceOrder ?? 0) - (a.sourceOrder ?? 0); // later source wins
}

/** Returns <0 when spec `a` is higher than `b`. */
function compareSpecificity(a, b) {
  const x = Array.isArray(a) ? a : [0, 0, 0];
  const y = Array.isArray(b) ? b : [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  }
  return 0;
}

/** Extract the first `var(--name)` token name from a value, or null. */
function extractVar(value) {
  const m = String(value || '').match(/var\(\s*(--[\w-]+)/);
  return m ? m[1] : null;
}
