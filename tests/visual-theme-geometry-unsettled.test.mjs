/**
 * @fileoverview Upstream report 7757c712: theme_geometry_drift blocked wine #1778 on a capture
 * whose dark cell measured a custom element (`dish-input`) at 0x0 — read before the component
 * registered — while reruns found nothing. A measurement taken before layout settled must never
 * become a blocker.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runThemeParity, assessGeometryComparability, isRacingPair, structuralMismatchSurfaces } from '../scripts/lib/visual/theme-parity.mjs';
import { runExtract } from '../scripts/lib/visual/extract.mjs';

const pc = { propertyPolicy: { mustMatchGeometry: ['width', 'height'] }, tolerances: { geometryPx: 1 }, themes: [{ name: 'light' }, { name: 'dark' }] };
const node = (theme, key, w, undefinedElements = []) => ({ nodeKey: key, device: 'desktop', theme, surfaceId: 's', computed: { width: `${w}px`, height: '30px' }, undefinedElements });
const drifts = (nodes) => runThemeParity(nodes, pc).filter((f) => f.class === 'theme_geometry_drift').length;

test('a capture that raced a custom element yields no drift on it OR its neighbours, and marks the surface unverified', () => {
  const nodes = {
    light: [node('light', 'input', 203), node('light', 'header-h1', 204.8)],
    dark: [node('dark', 'input', 0, ['dish-input']), node('dark', 'header-h1', 161.6, ['dish-input'])],
  };
  nodes.light[1].undefinedElements = [];
  assert.equal(isRacingPair(nodes.light[0], nodes.dark[0]), true);
  assert.equal(drifts(nodes), 0);
  assert.deepEqual(assessGeometryComparability(nodes, pc), { surfaces: ['s'], skipped: 2 });
});

test('the check is not disarmed: same upgrade state still drifts, including a settled zero-area collapse', () => {
  assert.equal(drifts({ light: [node('light', 'a', 203)], dark: [node('dark', 'a', 160)] }), 1);
  assert.equal(drifts({ light: [node('light', 'a', 203)], dark: [node('dark', 'a', 0)] }), 1, 'a settled collapse is a real regression');
  assert.equal(drifts({ light: [node('light', 'a', 203, ['x-y'])], dark: [node('dark', 'a', 160, ['x-y'])] }), 1, 'same unresolved tag in both themes is consistent, compared normally');
  assert.equal(assessGeometryComparability({ light: [node('light', 'a', 203)], dark: [node('dark', 'a', 160)] }, pc).skipped, 0);
});

// upstream cae22af7: light and dark captures that hold DIFFERENT DOM are not a CSS difference.
test('a surface whose node-key sets differ between themes is unverifiable and emits no geometry drift', () => {
  const nodes = {
    light: [node('light', 'a', 203), node('light', 'b', 100)],
    dark: [node('dark', 'a', 160)],          // key 'b' absent in dark: a different tree, so 'a' moved for a different reason
  };
  assert.equal(drifts(nodes), 0, 'no theme_geometry_drift on a structurally different surface');
  assert.deepEqual(assessGeometryComparability(nodes, pc), { surfaces: ['s'], skipped: 2 });
  assert.deepEqual([...structuralMismatchSurfaces(nodes.light, nodes.dark)], ['s']);
});

test('control: identical key sets with a real width difference still drift; a display-only difference is not structural', () => {
  assert.equal(drifts({ light: [node('light', 'a', 203), node('light', 'b', 100)], dark: [node('dark', 'a', 160), node('dark', 'b', 100)] }), 1);
  const hidden = { ...node('dark', 'b', 0), displayed: false };
  const nodes = { light: [node('light', 'a', 203), node('light', 'b', 100)], dark: [node('dark', 'a', 160), hidden] };
  assert.deepEqual(assessGeometryComparability(nodes, pc), { surfaces: [], skipped: 0 });
  assert.equal(drifts(nodes), 1, 'same keys: a theme-conditional display:none does not disarm the check');
});

test('a surface captured in the SECOND theme only is still reported (skipped is not a first-theme count)', () => {
  const nodes = { light: [{ ...node('light', 'a', 10), surfaceId: 'A' }], dark: [{ ...node('dark', 'a', 10), surfaceId: 'A' }, { ...node('dark', 'b', 10), surfaceId: 'B' }] };
  assert.deepEqual(assessGeometryComparability(nodes, pc), { surfaces: ['B'], skipped: 1 });
  const mirror = { light: nodes.dark, dark: nodes.light };
  assert.deepEqual(assessGeometryComparability(mirror, pc), { surfaces: ['B'], skipped: 1 });
});

test('duplicate keys count: [a, b, b] vs [a, b] is structural, in both directions; equal multiplicities are not', () => {
  const L = [node('light', 'a', 1), node('light', 'b', 1), node('light', 'b', 1)];
  const D = [node('dark', 'a', 1), node('dark', 'b', 1)];
  assert.deepEqual([...structuralMismatchSurfaces(L, D)], ['s']);
  assert.deepEqual([...structuralMismatchSurfaces(D, L)], ['s']);
  assert.deepEqual([...structuralMismatchSurfaces(L, [...D, node('dark', 'b', 1)])], []);
});

test('nodes without a nodeKey and a surface present in one theme only are handled', () => {
  assert.deepEqual([...structuralMismatchSurfaces([{ surfaceId: 's' }], [])], []);
  assert.deepEqual([...structuralMismatchSurfaces([node('light', 'a', 1)], [])], ['s']);
});

// The component registers 1.2s after load, in DARK only: nothing else on the page changes, so the
// style fingerprint is stable and there is no network traffic — the shape the old barrier missed.
const PAGE = `<!doctype html><html><body><main class="s"><dish-input></dish-input></main>
<script>
const dark=/dark/.test(location.search);
const def=()=>customElements.define('dish-input',class extends HTMLElement{connectedCallback(){this.style.display='block';this.style.width='203px';this.style.height='30px';}});
if(dark) setTimeout(def,1200); else def();
</script></body></html>`;
const contract = {
  version: 1,
  surfaces: [{ id: 's', selector: '.s', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [{ name: 'light', apply: { mode: 'class', target: 'html', value: 'light' } }, { name: 'dark', apply: { mode: 'class', target: 'html', value: 'dark' } }],
};

test('live: a custom element registering late is captured upgraded, not at 0x0', async (t) => {
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE); });
  await new Promise((r) => server.listen(0, r));
  try {
    const base = `http://127.0.0.1:${server.address().port}/`;
    // darkness is signalled through the URL so only the dark cell is late
    const run = (u) => runExtract({ url: u, contract: { ...contract, themes: [contract.themes[1]] }, devices: [{ name: 'desktop', viewport: { width: 800, height: 600 } }], timeoutMs: 15000 });
    const r = await run(`${base}?dark`);
    if (!r.ok && r.code === 'NO_CHROMIUM') {
      if (process.env.CI || process.env.GITHUB_ACTIONS) assert.fail('Chromium missing in CI');
      t.skip('Chromium not installed'); return;
    }
    assert.ok(r.ok);
    const el = r.perState.flatMap((s) => s.nodes).find((n) => n.tag === 'dish-input');
    assert.ok(el, `dish-input captured: ${JSON.stringify(r.warnings)}`);
    assert.equal(el.rect.width, 203, 'captured after the component registered');
    assert.equal(el.rect.height, 30);
    assert.deepEqual(el.undefinedElements, [], 'nothing left un-upgraded');
  } finally { server.close(); }
});

test('live: an element that never registers is recorded as undefined on that capture', async (t) => {
  const never = PAGE.replace('setTimeout(def,1200)', 'void 0');
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(never); });
  await new Promise((r) => server.listen(0, r));
  try {
    const r = await runExtract({ url: `http://127.0.0.1:${server.address().port}/?dark`, contract: { ...contract, themes: [contract.themes[1]] }, devices: [{ name: 'desktop', viewport: { width: 800, height: 600 } }], timeoutMs: 15000, settleMs: 1500 });
    if (!r.ok && r.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
    const el = r.perState.flatMap((s) => s.nodes).find((n) => n.tag === 'dish-input');
    assert.deepEqual(el?.undefinedElements, ['dish-input'], JSON.stringify({ w: r.warnings, tags: r.perState.flatMap((s) => s.nodes.map((n) => n.tag)) }));
  } finally { server.close(); }
});

test('surface is unverified on differing upgrade state even when the upgrade left no matching node pair', () => {
  const nodes = { light: [node('light', 'only-light', 10)], dark: [node('dark', 'only-dark', 10, ['late-widget'])] };
  assert.deepEqual(assessGeometryComparability(nodes, pc).surfaces, ['s']);
});

test('live: an element that can never upgrade (invalid is=) does not spin the barrier', async (t) => {
  const page = '<!doctype html><html><body><main class="s"><div is="x-never">hi</div><button>b</button></main></body></html>';
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(page); });
  await new Promise((r) => server.listen(0, r));
  try {
    const t0 = Date.now();
    const r = await runExtract({ url: `http://127.0.0.1:${server.address().port}/`, contract: { ...contract, themes: [contract.themes[1]] }, devices: [{ name: 'desktop', viewport: { width: 800, height: 600 } }], timeoutMs: 15000 });
    if (!r.ok && r.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
    assert.equal(r.perState.length, 1, JSON.stringify(r.warnings));
    assert.ok(Date.now() - t0 < 8000);
  } finally { server.close(); }
});
