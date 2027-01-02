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

  // Wholly outside an overflow:hidden|clip ancestor (a collapsed panel, a carousel slide).
  // Scroll containers are not clips: their content stays reachable.
  const clippedAway = (el, r) => {
    const position = getComputedStyle(el).position;
    if (position === 'fixed') return false;
    let escaping = position === 'absolute';
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'contents') continue;
      if (escaping) {
        if (cs.position === 'static' && cs.transform === 'none') continue;
        escaping = false;
      }
      const ar = a.getBoundingClientRect();
      if (/(hidden|clip)/.test(cs.overflowX) && !overlap(r.left, r.right, ar.left, ar.right)) return true;
      if (/(hidden|clip)/.test(cs.overflowY) && !overlap(r.top, r.bottom, ar.top, ar.bottom)) return true;
      if (cs.position === 'fixed') return false;
      if (cs.position === 'absolute') escaping = true;
    }
    return false;
  };

  // A closed drawer parked outside the page. Nothing inside a scroller is judged.
  const offScreen = (el, r) => {
    let fixed = false;
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (a !== el && /(auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY}`)) return false;
      if (cs.position === 'fixed') fixed = true;
    }
    if (fixed) return r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight;
    return r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0;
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
        if (clippedAway(owner, r)) { seen = 'clipped away by an ancestor'; continue; }
        if (offScreen(owner, r)) { seen = 'positioned off screen'; continue; }
        rendered = true;
        break;
      }
      if (rendered) break;
    }
    if (!rendered) out[s.id] = why(root, seen);
  }
  return out;
}
