/**
 * @fileoverview Is a surface actually on screen? A root that matches and has
 * children may be closed, signed out or on another view.
 *
 * @module scripts/lib/visual/surface-rendered
 */

/**
 * Runs IN THE PAGE (`page.evaluate`), so it must stay self-contained.
 *
 * A surface is rendered when its root or anything inside it has a non-empty box
 * that is visible and not hidden away. So a `display:contents` or zero-size root
 * with visible children is rendered, and so is anything below the fold.
 *
 * @param {Array<{id:string, selector:string}>} surfaces
 * @returns {Record<string,string>} id → why nothing of it is rendered; rendered or unmatched surfaces are absent
 */
export function findUnrenderedSurfaces(surfaces) {
  const overlap = (a1, a2, b1, b2) => Math.min(a2, b2) > Math.max(a1, b1);

  // `clip-path` that leaves no area: a closed `circle(0)`, or percentage `inset()` (the
  // visually-hidden idiom). Other shapes and pixel insets are not judged.
  const clippedToNothing = (el) => {
    for (let a = el; a; a = a.parentElement) {
      const clip = getComputedStyle(a).clipPath || '';
      if (/^circle\(0(px|%)?[ )]/.test(clip)) return true;
      const m = /^inset\(([^)]*?)(?: round .*)?\)$/.exec(clip);
      if (!m) continue;
      const [top, right = top, bottom = top, left = right] = m[1].trim().split(/\s+/);
      const pct = (v) => (v.endsWith('%') ? parseFloat(v) : 0);
      if (pct(top) + pct(bottom) >= 100 || pct(left) + pct(right) >= 100) return true;
    }
    return false;
  };

  // A positioned element skips the clips below its containing block; a fixed one skips all
  // of them unless a transformed ancestor contains it.
  const contains = (cs, position) => cs.transform !== 'none' || (position === 'absolute' && cs.position !== 'static');

  // Wholly outside an overflow:hidden|clip ancestor (a collapsed panel, a carousel slide).
  // Scroll containers are not clips: their content stays reachable.
  const clippedAway = (el, r) => {
    const position = getComputedStyle(el).position;
    let escaping = position === 'absolute' || position === 'fixed' ? position : null;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'contents') continue;
      if (escaping) {
        if (!contains(cs, escaping)) continue;
        escaping = null;
      }
      const ar = a.getBoundingClientRect();
      if (/(hidden|clip)/.test(cs.overflowX) && !overlap(r.left, r.right, ar.left, ar.right)) return true;
      if (/(hidden|clip)/.test(cs.overflowY) && !overlap(r.top, r.bottom, ar.top, ar.bottom)) return true;
      if (cs.position === 'absolute' || cs.position === 'fixed') escaping = cs.position;
    }
    return false;
  };

  const outsideViewport = (r) => r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight;

  // A closed drawer parked outside the page. Under `position: fixed` the viewport decides:
  // judged on the fixed box itself when something inside it scrolls (the content is then
  // reachable), else on the content's box. A scroller ABOVE the fixed box moves nothing.
  // Otherwise nothing inside a scroller is judged, and past the right or bottom edge only
  // counts when the page itself cannot scroll there.
  const offScreen = (el, r) => {
    let scroller = false;
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (a !== el && /(auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY}`)) scroller = true;
      if (cs.position === 'fixed') return outsideViewport(scroller ? a.getBoundingClientRect() : r);
    }
    const pastRight = r.left >= window.innerWidth;
    const pastBottom = r.top >= window.innerHeight;
    if (scroller) return false;
    if (r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0) return true;
    const pageClips = (axis) => [document.documentElement, document.body].some((a) => /(hidden|clip)/.test(getComputedStyle(a)[axis]));
    return (pastRight && pageClips('overflowX')) || (pastBottom && pageClips('overflowY'));
  };

  const visible = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true, checkVisibilityCSS: true, checkOpacity: true });

  const why = (root, seen) => {
    for (let a = root; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'none') return 'display:none';
      if (parseFloat(cs.opacity) === 0) return 'opacity:0';
    }
    if (getComputedStyle(root).visibility !== 'visible') return 'visibility:hidden';
    return seen || 'nothing in it has a visible box';
  };

  const out = {};
  for (const s of surfaces) {
    const root = document.querySelector(s.selector);
    if (!root) continue;
    let seen = null;
    let rendered = false;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      let boxes;
      let owner = el;
      if (getComputedStyle(el).display === 'contents') {
        // No box of its own: only its direct text paints, judged through the parent.
        boxes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()).flatMap((n) => {
          const range = document.createRange();
          range.selectNodeContents(n);
          return [...range.getClientRects()];
        });
        owner = el.parentElement;
        if (!boxes.length || getComputedStyle(el).visibility !== 'visible') continue;
        while (owner && getComputedStyle(owner).display === 'contents') owner = owner.parentElement;
        if (!owner || !owner.checkVisibility({ opacityProperty: true, checkOpacity: true })) continue;
      } else {
        if (!visible(el)) continue;
        boxes = [el.getBoundingClientRect()];
      }
      for (const r of boxes) {
        if (r.width <= 0 || r.height <= 0) continue;
        if (clippedToNothing(el)) break;
        // `el`, not `owner`: for display:contents text the parent itself may be the clip.
        if (clippedAway(el, r)) { seen = 'clipped away by an ancestor'; continue; }
        if (offScreen(el, r)) { seen = 'positioned off screen'; continue; }
        rendered = true;
        break;
      }
      if (rendered) break;
    }
    if (!rendered) out[s.id] = why(root, seen);
  }
  return out;
}
